(function() {
    'use strict';

    const state = {
        isHost: false,
        myPeerId: null,
        roomId: null,
        peer: null,
        connections: [],
        mediaCalls: [],
        currentSource: { type: null, url: null, iframeHtml: null },
        isRemoteAction: false,
        player: null,
        hls: null,
        localStream: null,
        peerNames: {}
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
        reactionBtns: document.querySelectorAll('.reaction-btn')
    };

    function initPlayer() {
        if (!state.player) {
            state.player = new Plyr(DOM.player, {
                controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume', 'fullscreen'],
                autoplay: false,
                hideControls: true
            });

            state.player.on('play', () => {
                if (state.isHost && !state.isRemoteAction) {
                    broadcast({ type: 'play' });
                }
            });

            state.player.on('pause', () => {
                if (state.isHost && !state.isRemoteAction) {
                    broadcast({ type: 'pause' });
                }
            });

            state.player.on('seeked', () => {
                if (state.isHost && !state.isRemoteAction) {
                    broadcast({ 
                        type: 'seek', 
                        time: state.player.currentTime 
                    });
                }
            });
        }
    }

    function initPeer() {
        const hash = window.location.hash.slice(1);
        
        if (!hash) {
            state.isHost = true;
            const roomId = generateRoomId();
            state.roomId = roomId;
            window.location.hash = roomId;
            
            DOM.roleBadge.textContent = 'Хост';
            DOM.roleBadge.style.color = 'var(--success)';
            DOM.roleBadge.style.borderColor = 'var(--success)';
            
            state.peer = new Peer(roomId, { debug: 1 });
            
            state.peer.on('open', (id) => {
                state.myPeerId = id;
                updateConnectionStatus(true);
                updatePeerList();
            });

            state.peer.on('connection', (conn) => {
                state.connections.push(conn);
                
                conn.on('data', (data) => handleDataFromGuest(conn, data));
                conn.on('close', () => {
                    state.connections = state.connections.filter(c => c !== conn);
                    updatePeerList();
                });
                
                sendCurrentStateTo(conn);
                updatePeerList();

                if (state.localStream) {
                    const call = state.peer.call(conn.peer, state.localStream);
                    if (call) {
                        state.mediaCalls.push(call);
                        call.on('close', () => {
                            state.mediaCalls = state.mediaCalls.filter(c => c !== call);
                        });
                    }
                }
            });

            state.peer.on('call', (call) => {
                call.answer();
            });

        } else {
            state.isHost = false;
            state.roomId = hash;
            
            DOM.roleBadge.textContent = 'Участник';
            DOM.roleBadge.style.color = 'var(--accent)';
            DOM.roleBadge.style.borderColor = 'var(--accent)';
            
            state.peer = new Peer(null, { debug: 1 });
            
            state.peer.on('open', (id) => {
                state.myPeerId = id;
                updateConnectionStatus(true);
                
                const conn = state.peer.connect(state.roomId, { reliable: true });
                state.connections.push(conn);
                
                conn.on('open', () => {
                    updatePeerList();
                });
                
                conn.on('data', (data) => handleDataFromHost(data));
                conn.on('close', () => {
                    updateConnectionStatus(false);
                });
            });

            state.peer.on('call', (call) => {
                call.answer();
                call.on('stream', (remoteStream) => {
                    DOM.player.srcObject = remoteStream;
                    DOM.iframeContainer.classList.add('hidden');
                    DOM.player.classList.remove('hidden');
                    if (state.player) {
                        state.player.play().catch(e => console.log('Autoplay blocked'));
                    }
                });
            });
        }

        state.peer.on('error', (err) => {
            console.error('PeerJS ошибка:', err);
            updateConnectionStatus(false);
            alert('Ошибка соединения: ' + err.type);
        });

        state.peer.on('disconnected', () => {
            updateConnectionStatus(false);
            setTimeout(() => state.peer.reconnect(), 3000);
        });
    }

    function handleDataFromGuest(conn, data) {
        if (data.type === 'reaction') {
            relayToOthers(conn, data);
            showReaction(data.emoji);
        } else if (data.type === 'request-state') {
            sendCurrentStateTo(conn);
        }
    }

    function handleDataFromHost(data) {
        switch (data.type) {
            case 'sync-state':
                applyState(data);
                break;
            case 'play':
                if (!state.isHost) {
                    state.isRemoteAction = true;
                    state.player.play().catch(e => console.log('Autoplay blocked'));
                    setTimeout(() => state.isRemoteAction = false, 100);
                }
                break;
            case 'pause':
                if (!state.isHost) {
                    state.isRemoteAction = true;
                    state.player.pause();
                    setTimeout(() => state.isRemoteAction = false, 100);
                }
                break;
            case 'seek':
                if (!state.isHost) {
                    state.isRemoteAction = true;
                    state.player.currentTime = data.time;
                    setTimeout(() => state.isRemoteAction = false, 100);
                }
                break;
            case 'change-source':
                if (!state.isHost) {
                    applySource(data.source);
                }
                break;
            case 'reaction':
                showReaction(data.emoji);
                break;
            case 'peer-list':
                if (!state.isHost) {
                    updatePeerListUI(data.peers, data.count);
                }
                break;
        }
    }

    function broadcast(data) {
        state.connections.forEach(conn => {
            if (conn.open) {
                conn.send(data);
            }
        });
    }

    function relayToOthers(senderConn, data) {
        state.connections.forEach(conn => {
            if (conn !== senderConn && conn.open) {
                conn.send(data);
            }
        });
    }

    function sendCurrentStateTo(conn) {
        if (!state.isHost) return;
        
        const syncData = {
            type: 'sync-state',
            source: state.currentSource,
            isPlaying: state.player ? !state.player.paused : false,
            currentTime: state.player ? state.player.currentTime : 0,
            peers: getPeerNames(),
            count: state.connections.length + 1
        };
        
        if (conn.open) {
            conn.send(syncData);
        }
    }

    function applyState(data) {
        if (data.source && (data.source.url || data.source.iframeHtml)) {
            applySource(data.source);
        }
        
        if (data.currentTime > 0) {
            state.isRemoteAction = true;
            DOM.player.currentTime = data.currentTime;
            setTimeout(() => {
                if (data.isPlaying) {
                    state.player.play().catch(e => console.log('Autoplay blocked'));
                } else {
                    state.player.pause();
                }
                state.isRemoteAction = false;
            }, 300);
        }
        
        if (data.peers) {
            updatePeerListUI(data.peers, data.count);
        }
    }

    function applySource(source) {
        state.currentSource = source;
        
        if (state.hls) {
            state.hls.destroy();
            state.hls = null;
        }
        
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
                iframe.allow = 'autoplay; fullscreen; picture-in-picture';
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
                    state.hls.on(Hls.Events.MANIFEST_PARSED, () => {});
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

    function hostChangeSource(source) {
        state.currentSource = source;
        applySource(source);
        
        broadcast({
            type: 'change-source',
            source: source
        });
        
        if (state.player) {
            state.player.pause();
        }
    }

    async function handleLocalFile(file) {
        if (!state.isHost) {
            alert('Только хост может выбирать локальный файл.');
            return;
        }
        
        DOM.fileNameDisplay.textContent = file.name;
        
        const objectUrl = URL.createObjectURL(file);
        const source = { type: 'url', url: objectUrl };
        hostChangeSource(source);
        
        DOM.player.src = objectUrl;
        
        DOM.player.onloadedmetadata = () => {
            try {
                const stream = DOM.player.captureStream();
                state.localStream = stream;
                
                state.connections.forEach(conn => {
                    if (conn.open) {
                        const call = state.peer.call(conn.peer, stream);
                        if (call) {
                            state.mediaCalls.push(call);
                            call.on('close', () => {
                                state.mediaCalls = state.mediaCalls.filter(c => c !== call);
                            });
                        }
                    }
                });
            } catch (e) {
                console.error('Не удалось захватить поток:', e);
                alert('Ваш браузер не поддерживает стриминг локального файла через WebRTC.');
            }
        };
    }

    function sendReaction(emoji) {
        showReaction(emoji);
        
        if (state.isHost) {
            broadcast({ type: 'reaction', emoji });
        } else {
            const conn = state.connections[0];
            if (conn && conn.open) {
                conn.send({ type: 'reaction', emoji });
            }
        }
    }

    function showReaction(emoji) {
        const el = document.createElement('div');
        el.className = 'floating-emoji';
        el.textContent = emoji;
        
        const left = 10 + Math.random() * 80;
        el.style.left = left + '%';
        
        DOM.reactionsLayer.appendChild(el);
        
        setTimeout(() => {
            if (el.parentNode) el.parentNode.removeChild(el);
        }, 2500);
    }

    function generateRoomId() {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        let result = '';
        for (let i = 0; i < 6; i++) {
            result += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return result;
    }

    function updateConnectionStatus(online) {
        if (online) {
            DOM.connStatus.classList.add('online');
            DOM.connStatus.classList.remove('offline');
        } else {
            DOM.connStatus.classList.remove('online');
            DOM.connStatus.classList.add('offline');
        }
    }

    function updatePeerList() {
        if (!state.isHost) return;
        
        const names = getPeerNames();
        const count = state.connections.length + 1;
        
        updatePeerListUI(names, count);
        
        broadcast({
            type: 'peer-list',
            peers: names,
            count: count
        });
    }

    function getPeerNames() {
        const names = ['Хост'];
        state.connections.forEach((conn, idx) => {
            names.push(`Гость ${idx + 1}`);
        });
        return names;
    }

    function updatePeerListUI(names, count) {
        DOM.peerCount.textContent = count;
        
        DOM.peerList.innerHTML = '';
        
        names.forEach((name, idx) => {
            const li = document.createElement('li');
            li.className = 'peer-item' + (idx === 0 ? ' self' : '');
            li.textContent = name;
            DOM.peerList.appendChild(li);
        });
    }

    function setupUI() {
        DOM.loadUrlBtn.addEventListener('click', () => {
            if (!state.isHost) {
                alert('Только хост может менять видео.');
                return;
            }
            
            const input = DOM.videoUrlInput.value.trim();
            if (!input) return;
            
            let source;
            
            if (input.includes('<iframe')) {
                source = { type: 'iframe', iframeHtml: input };
            } else if (input.startsWith('http')) {
                source = { type: 'url', url: input };
            } else {
                alert('Введите корректную ссылку или iframe код.');
                return;
            }
            
            hostChangeSource(source);
        });

        DOM.localFileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) {
                handleLocalFile(file);
            }
        });

        DOM.copyLinkBtn.addEventListener('click', () => {
            const url = window.location.href;
            navigator.clipboard.writeText(url).then(() => {
                const originalText = DOM.copyLinkBtn.textContent;
                DOM.copyLinkBtn.textContent = 'Скопировано!';
                setTimeout(() => {
                    DOM.copyLinkBtn.textContent = originalText;
                }, 2000);
            }).catch(() => {
                alert('Ссылка: ' + url);
            });
        });

        DOM.reactionBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const emoji = btn.dataset.emoji;
                sendReaction(emoji);
            });
        });

        DOM.videoUrlInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                DOM.loadUrlBtn.click();
            }
        });
    }

    function start() {
        initPlayer();
        setupUI();
        initPeer();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

})();
