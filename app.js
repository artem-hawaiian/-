(function() {
    'use strict';

    const firebaseConfig = {
        apiKey: "AIzaSyACPquuQFR5QfSeTxmIeGGVH-wQgvjZMDM",
        authDomain: "narkolarp.firebaseapp.com",
        databaseURL: "https://narkolarp-default-rtdb.firebaseio.com",
        projectId: "narkolarp",
        storageBucket: "narkolarp.firebasestorage.app",
        messagingSenderId: "16238094047",
        appId: "1:16238094047:web:d2c1646bcbd255bc836b6a",
        measurementId: "G-YQ6HHN1YGX"
    };

    firebase.initializeApp(firebaseConfig);
    const db = firebase.database();

    const AVATARS = ['😀','😎','🤓','😺','🦊','🐼','🐸','👽','🤖','🦄','🐙','🐲'];

    const state = {
        isHost: false,
        myId: null,
        roomId: null,
        currentSource: { type: null, url: null, iframeHtml: null },
        isRemoteAction: false,
        player: null,
        hls: null,
        profile: { nick: '', avatar: AVATARS[0] },
        roomRef: null,
        listeners: [],
        lastSentTime: 0,
        peers: {}
    };

    const DOM = {
        player: document.getElementById('player'),
        playerWrapper: document.getElementById('player-wrapper'),
        iframeContainer: document.getElementById('iframe-container'),
        reactionsLayer: document.getElementById('reactions-layer'),
        roleBadge: document.getElementById('role-badge'),
        connStatus: document.getElementById('conn-status'),
        peerCount: document.getElementById('peer-count'),
        peerList: document.getElementById('peer-list'),
        videoUrlInput: document.getElementById('video-url-input'),
        loadUrlBtn: document.getElementById('load-url-btn'),
        localFileInput: document.getElementById('local-file-input'),
        fileNameDisplay: document.getElementById('file-name-display'),
        copyLinkBtn: document.getElementById('copy-link-btn'),
        reactionBtns: document.querySelectorAll('.reaction-btn'),
        nicknameInput: document.getElementById('nickname-input'),
        saveProfileBtn: document.getElementById('save-profile-btn'),
        avatarPicker: document.getElementById('avatar-picker'),
        hostOnlySections: document.querySelectorAll('.host-only')
    };

    function loadProfile() {
        try {
            const saved = JSON.parse(localStorage.getItem('narkolarp_profile') || '{}');
            if (saved.nick) state.profile.nick = saved.nick;
            if (saved.avatar) state.profile.avatar = saved.avatar;
        } catch (e) {}
        if (!state.profile.avatar) state.profile.avatar = AVATARS[Math.floor(Math.random() * AVATARS.length)];
    }

    function saveProfile() {
        localStorage.setItem('narkolarp_profile', JSON.stringify(state.profile));
    }

    function buildAvatarPicker() {
        DOM.avatarPicker.innerHTML = '';
        AVATARS.forEach(a => {
            const btn = document.createElement('button');
            btn.className = 'avatar-option' + (a === state.profile.avatar ? ' selected' : '');
            btn.textContent = a;
            btn.addEventListener('click', () => {
                state.profile.avatar = a;
                buildAvatarPicker();
                saveProfile();
                updateMyPresence();
            });
            DOM.avatarPicker.appendChild(btn);
        });
    }

    function initProfileUI() {
        loadProfile();
        DOM.nicknameInput.value = state.profile.nick;
        buildAvatarPicker();
        DOM.saveProfileBtn.addEventListener('click', () => {
            const nick = DOM.nicknameInput.value.trim();
            if (nick) state.profile.nick = nick;
            saveProfile();
            updateMyPresence();
        });
    }

    function initPlayer() {
        if (!state.player) {
            state.player = new Plyr(DOM.player, {
                controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume', 'fullscreen'],
                autoplay: false,
                hideControls: true
            });

            state.player.on('play', () => {
                if (state.isHost && !state.isRemoteAction) {
                    writeState({ isPlaying: true });
                }
            });
            state.player.on('pause', () => {
                if (state.isHost && !state.isRemoteAction) {
                    writeState({ isPlaying: false });
                }
            });
            state.player.on('seeked', () => {
                if (state.isHost && !state.isRemoteAction) {
                    writeState({ currentTime: state.player.currentTime });
                }
            });
        }
    }

    function initRoom() {
        const hash = window.location.hash.slice(1);

        if (!hash) {
            state.isHost = true;
            const roomId = generateRoomId();
            state.roomId = roomId;
            window.location.hash = roomId;

            DOM.roleBadge.textContent = 'Хост';
            DOM.roleBadge.style.color = 'var(--success)';
            DOM.roleBadge.style.borderColor = 'var(--success)';
            DOM.hostOnlySections.forEach(el => el.classList.add('visible'));
        } else {
            state.isHost = false;
            state.roomId = hash;
            DOM.roleBadge.textContent = 'Участник';
            DOM.roleBadge.style.color = 'var(--accent)';
            DOM.roleBadge.style.borderColor = 'var(--accent)';
        }

        state.myId = 'u_' + Math.random().toString(36).substr(2, 9);
        state.roomRef = db.ref('rooms/' + state.roomId);

        updateConnectionStatus(true);
        setupPresence();
        listenRoom();
    }

    function generateRoomId() {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        let r = '';
        for (let i = 0; i < 6; i++) r += chars.charAt(Math.floor(Math.random() * chars.length));
        return r;
    }

    function setupPresence() {
        const myRef = state.roomRef.child('peers/' + state.myId);
        const presence = {
            nick: state.profile.nick || (state.isHost ? 'Хост' : 'Гость'),
            avatar: state.profile.avatar,
            isHost: state.isHost,
            joinedAt: firebase.database.ServerValue.TIMESTAMP
        };
        myRef.set(presence);
        myRef.onDisconnect().remove();
    }

    function updateMyPresence() {
        if (!state.roomRef) return;
        state.roomRef.child('peers/' + state.myId).update({
            nick: state.profile.nick || (state.isHost ? 'Хост' : 'Гость'),
            avatar: state.profile.avatar
        });
    }

    function listenRoom() {
        const stateRef = state.roomRef.child('state');
        const stateCb = stateRef.on('value', (snap) => {
            const val = snap.val();
            if (!val) return;
            if (state.isHost) return;
            applyRemoteState(val);
        });
        state.listeners.push(() => stateRef.off('value', stateCb));

        const peersRef = state.roomRef.child('peers');
        const peersCb = peersRef.on('value', (snap) => {
            const val = snap.val() || {};
            state.peers = val;
            updatePeerListUI(val);
        });
        state.listeners.push(() => peersRef.off('value', peersCb));

        const reactionsRef = state.roomRef.child('reactions');
        const reactionsCb = reactionsRef.on('child_added', (snap) => {
            const val = snap.val();
            if (val && val.emoji && val.from !== state.myId) {
                showReaction(val.emoji);
            }
            setTimeout(() => snap.ref.remove(), 3000);
        });
        state.listeners.push(() => reactionsRef.off('child_added', reactionsCb));
    }

    function applyRemoteState(val) {
        if (val.source && val.source.url !== state.currentSource.url) {
            applySource(val.source);
        } else if (val.source && val.source.iframeHtml && val.source.iframeHtml !== state.currentSource.iframeHtml) {
            applySource(val.source);
        }

        if (typeof val.currentTime === 'number' && !isNaN(val.currentTime)) {
            const diff = Math.abs(DOM.player.currentTime - val.currentTime);
            if (diff > 1.5) {
                state.isRemoteAction = true;
                DOM.player.currentTime = val.currentTime;
                setTimeout(() => { state.isRemoteAction = false; }, 300);
            }
        }

        if (typeof val.isPlaying === 'boolean') {
            state.isRemoteAction = true;
            if (val.isPlaying && DOM.player.paused) {
                DOM.player.play().catch(() => {});
            } else if (!val.isPlaying && !DOM.player.paused) {
                DOM.player.pause();
            }
            setTimeout(() => { state.isRemoteAction = false; }, 300);
        }
    }

    function writeState(partial) {
        if (!state.isHost || !state.roomRef) return;
        const data = {};
        if ('isPlaying' in partial) data.isPlaying = partial.isPlaying;
        if ('currentTime' in partial) data.currentTime = partial.currentTime;
        if ('source' in partial) data.source = partial.source;
        data.updatedAt = firebase.database.ServerValue.TIMESTAMP;
        state.roomRef.child('state').update(data);
    }

    function hostChangeSource(source) {
        state.currentSource = source;
        applySource(source);
        if (!state.roomRef) return;
        state.roomRef.child('state').set({
            source: source,
            isPlaying: false,
            currentTime: 0,
            updatedAt: firebase.database.ServerValue.TIMESTAMP
        });
        if (state.player) state.player.pause();
    }

    function applySource(source) {
        state.currentSource = source;
        if (state.hls) { state.hls.destroy(); state.hls = null; }
        DOM.iframeContainer.classList.add('hidden');
        DOM.iframeContainer.innerHTML = '';
        DOM.player.classList.remove('hidden');

        if (source.type === 'iframe' && source.iframeHtml) {
            DOM.player.classList.add('hidden');
            DOM.iframeContainer.classList.remove('hidden');
            const match = source.iframeHtml.match(/src=["']([^"']+)["']/);
            if (match && match[1]) {
                const iframe = document.createElement('iframe');
                iframe.src = match[1];
                iframe.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
                iframe.allowFullscreen = true;
                DOM.iframeContainer.appendChild(iframe);
            }
            if (state.player) state.player.pause();
        } else if (source.type === 'url') {
            DOM.player.classList.remove('hidden');
            if (source.url.includes('.m3u8')) {
                if (Hls.isSupported()) {
                    state.hls = new Hls();
                    state.hls.loadSource(source.url);
                    state.hls.attachMedia(DOM.player);
                } else if (DOM.player.canPlayType('application/vnd.apple.mpegurl')) {
                    DOM.player.src = source.url;
                }
            } else {
                DOM.player.src = source.url;
            }
            if (state.player) {
                state.player.source = {
                    type: 'video',
                    sources: [{ src: source.url, type: source.url.includes('.m3u8') ? 'application/x-mpegURL' : 'video/mp4' }]
                };
            }
        }
    }

    function handleLocalFile(file) {
        if (!state.isHost) { alert('Только хост может выбирать локальный файл.'); return; }
        DOM.fileNameDisplay.textContent = file.name;
        const objectUrl = URL.createObjectURL(file);
        hostChangeSource({ type: 'url', url: objectUrl });
        DOM.player.src = objectUrl;
    }

    function sendReaction(emoji) {
        if (!state.roomRef) return;
        const ref = state.roomRef.child('reactions').push();
        ref.set({ emoji: emoji, from: state.myId, ts: firebase.database.ServerValue.TIMESTAMP });
    }

    function showReaction(emoji) {
        const el = document.createElement('div');
        el.className = 'floating-emoji';
        el.textContent = emoji;
        el.style.left = (10 + Math.random() * 80) + '%';
        DOM.reactionsLayer.appendChild(el);
        setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 2500);
    }

    function updateConnectionStatus(online) {
        DOM.connStatus.classList.toggle('online', online);
        DOM.connStatus.classList.toggle('offline', !online);
    }

    function updatePeerListUI(peers) {
        const entries = Object.entries(peers || {});
        DOM.peerCount.textContent = entries.length;
        DOM.peerList.innerHTML = '';
        entries.sort((a, b) => (b[1].isHost ? 1 : 0) - (a[1].isHost ? 1 : 0));
        entries.forEach(([id, p]) => {
            const li = document.createElement('li');
            li.className = 'peer-item' + (id === state.myId ? ' self' : '');
            const av = document.createElement('span');
            av.className = 'peer-avatar';
            av.textContent = p.avatar || '👤';
            const name = document.createElement('span');
            name.className = 'peer-name';
            name.textContent = p.nick || 'Гость';
            li.appendChild(av);
            li.appendChild(name);
            DOM.peerList.appendChild(li);
        });
    }

    function setupUI() {
        DOM.loadUrlBtn.addEventListener('click', () => {
            if (!state.isHost) { alert('Только хост может менять видео.'); return; }
            const input = DOM.videoUrlInput.value.trim();
            if (!input) return;

            let source;

            const vkMatch = input.match(/(?:vkvideo\.ru|vk\.com)\/video(-?\d+)_(\d+)(?:\?t=([\dhms]+))?/);
            
            if (vkMatch) {
                const oid = vkMatch[1];
                const vid = vkMatch[2];
                const timeParam = vkMatch[3];

                let iframeSrc = `https://vk.ru/video_ext.php?oid=${oid}&id=${vid}&hd=2`;
                if (timeParam) {
                    iframeSrc += `&t=${timeParam}`;
                }

                source = { 
                    type: 'iframe', 
                    iframeHtml: `<iframe src="${iframeSrc}" width="100%" height="100%" allow="autoplay; encrypted-media; fullscreen; picture-in-picture;" frameborder="0" allowfullscreen></iframe>` 
                };
            } 
            else if (input.includes('<iframe')) {
                source = { type: 'iframe', iframeHtml: input };
            } 
            else if (input.startsWith('http')) {
                source = { type: 'url', url: input };
            } 
            else {
                alert('Введите корректную ссылку (VK, .mp4, .m3u8) или iframe код.');
                return;
            }

            hostChangeSource(source);
        });

        DOM.localFileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) handleLocalFile(file);
        });

        DOM.copyLinkBtn.addEventListener('click', () => {
            const url = window.location.href;
            navigator.clipboard.writeText(url).then(() => {
                const t = DOM.copyLinkBtn.textContent;
                DOM.copyLinkBtn.textContent = 'Скопировано!';
                setTimeout(() => { DOM.copyLinkBtn.textContent = t; }, 2000);
            }).catch(() => alert('Ссылка: ' + url));
        });

        DOM.reactionBtns.forEach(btn => {
            btn.addEventListener('click', () => sendReaction(btn.dataset.emoji));
        });

        DOM.videoUrlInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') DOM.loadUrlBtn.click();
        });
    }

    function start() {
        initProfileUI();
        initPlayer();
        setupUI();
        initRoom();

        setInterval(() => {
            if (state.isHost && state.player && !DOM.player.paused && !state.isRemoteAction) {
                writeState({ currentTime: DOM.player.currentTime, isPlaying: true });
            }
        }, 2000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

})();
