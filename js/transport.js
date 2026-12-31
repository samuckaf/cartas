/**
 * Camada Unificada de Transporte Multiplayer Offline
 * Suporta 3 modos de conexão usando o mesmo FDPGameEngine:
 *
 * 1) 'lan'  — Vários celulares conectados no mesmo Wi-Fi ou Roteador via Servidor Local (WebSocket 0 internet, 1 QR Code)
 * 2) 'p2p'  — Vários celulares conectados DIRETO entre si sem PC (WebRTC DataChannel via QR Code / Código Offline no Roteador do celular)
 * 3) 'pass' — Passa o Celular (1 único aparelho na roda com tela de sigilo)
 */

(function (global) {
  function getPersistentPlayerId() {
    let pid = sessionStorage.getItem('fdp_player_id');
    if (!pid) {
      pid = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      sessionStorage.setItem('fdp_player_id', pid);
    }
    return pid;
  }

  // ==========================================================================
  // Compactador de SDP WebRTC para gerar QR Codes pequenos e de leitura rápida
  // ==========================================================================
  function compressWebRTCSignal(desc, role) {
    const sdp = desc.sdp || '';
    const lines = sdp.split(/\r?\n/);
    let ufrag = '';
    let pwd = '';
    let fpAlg = 'sha-256';
    let fpHash = '';
    let sctpPort = '5000';
    const cands = [];

    for (const line of lines) {
      if (line.startsWith('a=ice-ufrag:')) ufrag = line.slice(12).trim();
      else if (line.startsWith('a=ice-pwd:')) pwd = line.slice(10).trim();
      else if (line.startsWith('a=fingerprint:')) {
        const parts = line.slice(14).trim().split(/\s+/);
        fpAlg = parts[0] || 'sha-256';
        fpHash = (parts[1] || '').replace(/:/g, '');
      } else if (line.startsWith('a=sctp-port:')) {
        sctpPort = line.slice(12).trim();
      } else if (line.startsWith('a=candidate:')) {
        // Guarda candidatos UDP host/srflx essenciais (IPv4 e mDNS .local)
        if (/ udp /i.test(line) && / typ (host|srflx)/i.test(line)) {
          const parts = line.slice(12).trim().split(/\s+/);
          // parts: [foundation, comp, proto, prio, ip, port, 'typ', type]
          const ip = parts[4];
          const port = parts[5];
          const typ = parts[7];
          // Ignora IPv6 link-local enorme se já houver IPv4/mDNS, para caber folgado no QR Code
          if (ip && port && !ip.includes(':')) {
            const entry = `${ip}:${port}:${typ === 'srflx' ? 's' : 'h'}`;
            if (!cands.includes(entry) && cands.length < 4) {
              cands.push(entry);
            }
          }
        }
      }
    }

    const payload = {
      t: role === 'offer' ? 'o' : 'a',
      u: ufrag,
      p: pwd,
      a: fpAlg === 'sha-256' ? undefined : fpAlg,
      f: fpHash,
      s: sctpPort === '5000' ? undefined : sctpPort,
      c: cands
    };

    const json = JSON.stringify(payload);
    return 'FDP1:' + btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decompressWebRTCSignal(token) {
    const clean = String(token || '').trim();
    if (!clean.startsWith('FDP1:')) {
      throw new Error('Código P2P inválido. Escaneie ou cole o código completo.');
    }
    let b64 = clean.slice(5).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const json = decodeURIComponent(escape(atob(b64)));
    const data = JSON.parse(json);

    const isOffer = data.t === 'o';
    const fpAlg = data.a || 'sha-256';
    const fpFormatted = (data.f.match(/.{1,2}/g) || []).join(':');
    const setupRole = isOffer ? 'actpass' : 'active';
    const sctpPort = data.s || '5000';

    const sdpLines = [
      'v=0',
      'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'a=extmap-allow-mixed',
      'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      `a=ice-ufrag:${data.u}`,
      `a=ice-pwd:${data.p}`,
      'a=ice-options:trickle',
      `a=fingerprint:${fpAlg} ${fpFormatted}`,
      `a=setup:${setupRole}`,
      'a=mid:0',
      `a=sctp-port:${sctpPort}`,
      'a=max-message-size:262144'
    ];

    (data.c || []).forEach((entry, idx) => {
      const [ip, port, tShort] = entry.split(':');
      const typ = tShort === 's' ? 'srflx' : 'host';
      const prio = 2122260223 - idx * 100;
      const extra = typ === 'srflx' ? ' raddr 0.0.0.0 rport 0' : '';
      sdpLines.push(`a=candidate:${idx + 1} 1 udp ${prio} ${ip} ${port} typ ${typ}${extra}`);
    });
    sdpLines.push('a=end-of-candidates', '');

    return {
      type: isOffer ? 'offer' : 'answer',
      sdp: sdpLines.join('\r\n')
    };
  }

  class FDPTransport {
    constructor(callbacks = {}) {
      this.playerId = getPersistentPlayerId();
      this.mode = null; // 'lan' | 'p2p' | 'pass'
      this.isHost = false;
      this.roomCode = null;
      this.lanIps = [];
      this.lanPort = 3000;
      this.engine = null;

      this.ws = null;
      this.remoteBaseUrl = null; // Fallback automático para o Render quando aberto no GitHub Pages / domínio próprio
      this.wsReconnectTimer = null;
      this.wsPingTimer = null;
      this.wsPongTimeout = null;
      this.lastStateVersion = 0;
      this.myProfile = { name: '', avatar: '😈', isSpectator: false };

      // Mapa de conexões WebRTC P2P
      this.p2pPeers = new Map(); // peerTempId -> { pc, dc, playerId }
      this.hostDataChannel = null;
      this.hostPeerConn = null;

      this.onPublicState = callbacks.onPublicState || (() => {});
      this.onPrivateState = callbacks.onPrivateState || (() => {});
      this.onReaction = callbacks.onReaction || (() => {});
      this.onRoomReady = callbacks.onRoomReady || (() => {});
      this.onError = callbacks.onError || (() => {});
      this.onConnectionStatus = callbacks.onConnectionStatus || (() => {});

      const verifyConnectionAndSync = () => {
        if (this.mode !== 'lan' || !this.roomCode) return;
        if (!this.ws || this.ws.readyState > 1) {
          this.connectLanWebSocket(true);
          return;
        }
        if (this.ws.readyState === WebSocket.OPEN) {
          this.sendPingAndExpectPong();
          if (!this.isHost) {
            this.ws.send(JSON.stringify({ type: 'request_sync' }));
          }
        }
      };

      // Reconecta e ressincroniza imediatamente ao voltar do segundo plano / desbloquear tela / voltar internet
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') verifyConnectionAndSync();
      });
      window.addEventListener('focus', verifyConnectionAndSync);
      window.addEventListener('online', verifyConnectionAndSync);
    }

    sendPingAndExpectPong() {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      try {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      } catch (_) {
        this.connectLanWebSocket(true);
        return;
      }
      if (this.wsPongTimeout) clearTimeout(this.wsPongTimeout);
      const checkedWs = this.ws;
      this.wsPongTimeout = setTimeout(() => {
        // Se não recebeu pong em 4s, o socket virou "zumbi" (comum no 4G/iOS) -> reconecta!
        if (this.ws === checkedWs && this.mode === 'lan' && this.roomCode) {
          this.connectLanWebSocket(true);
        }
      }, 4000);
    }

    async detectLanServer() {
      // 1. Tenta o próprio servidor (funciona em localhost, Wi-Fi LAN e direto no Render)
      if (location.protocol !== 'file:') {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 1400);
          const res = await fetch('/api/network-info', { signal: controller.signal, cache: 'no-store' });
          clearTimeout(timeout);
          if (res.ok) {
            const data = await res.json();
            if (data && data.ok) {
              this.remoteBaseUrl = null;
              this.lanIps = data.ips || [];
              this.lanPort = data.port || Number(location.port) || 3000;
              return data;
            }
          }
        } catch (_) {}
      }

      // 2. Se aberto no GitHub Pages ou domínio próprio, conecta automaticamente no servidor do Render
      const fallbackUrl = 'https://cartas-j03w.onrender.com';
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);
        const res = await fetch(`${fallbackUrl}/api/network-info`, { signal: controller.signal, cache: 'no-store' });
        clearTimeout(timeout);
        if (res.ok) {
          const data = await res.json();
          if (data && data.ok) {
            this.remoteBaseUrl = fallbackUrl;
            this.lanIps = [];
            this.lanPort = 443;
            return { ...data, serverMode: 'online', remoteUrl: fallbackUrl };
          }
        }
      } catch (_) {}
      return null;
    }

    getShareableJoinUrl() {
      if (!this.roomCode) return location.href;
      let origin = location.origin;
      let basePath = location.pathname || '/';
      if (
        (location.hostname === 'localhost' || location.hostname === '127.0.0.1') &&
        this.lanIps.length > 0
      ) {
        origin = `http://${this.lanIps[0].address}:${this.lanPort}`;
      }
      const modeParam = this.remoteBaseUrl ? 'online' : 'local';
      return `${origin}${basePath}?sala=${encodeURIComponent(this.roomCode)}&modo=${modeParam}`;
    }

    // ========================================================================
    // Inicialização do Motor Autoritativo no Host (LAN, P2P ou Pass & Play)
    // ========================================================================
    initHostEngine(customCards = []) {
      this.engine = new global.FDPGameEngine({
        customCards,
        onStateChange: (publicState) => {
          this.broadcastFromHost(publicState);
        },
        onReaction: (reaction) => {
          this.onReaction(reaction);
          this.sendHostPacketToAll({ kind: 'reaction', reaction });
        }
      });
    }

    broadcastFromHost(publicState) {
      // Atualiza o próprio Host
      this.onPublicState(publicState);
      if (this.mode !== 'pass') {
        this.onPrivateState(this.engine.getPrivateStateForPlayer(this.playerId));
      }

      if (this.mode === 'lan' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            type: 'from_host',
            payload: { kind: 'state_sync', publicState }
          })
        );
        for (const p of publicState.players) {
          if (p.id !== this.playerId && !p.isBot) {
            this.ws.send(
              JSON.stringify({
                type: 'from_host',
                targetPlayerId: p.id,
                payload: {
                  kind: 'private_sync',
                  privateState: this.engine.getPrivateStateForPlayer(p.id)
                }
              })
            );
          }
        }
      } else if (this.mode === 'p2p') {
        for (const peer of this.p2pPeers.values()) {
          if (peer.dc && peer.dc.readyState === 'open') {
            peer.dc.send(JSON.stringify({ kind: 'state_sync', publicState }));
            if (peer.playerId) {
              peer.dc.send(
                JSON.stringify({
                  kind: 'private_sync',
                  privateState: this.engine.getPrivateStateForPlayer(peer.playerId)
                })
              );
            }
          }
        }
      }
    }

    sendHostPacketToAll(payload) {
      if (this.mode === 'lan' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'from_host', payload }));
      } else if (this.mode === 'p2p') {
        const raw = JSON.stringify(payload);
        for (const peer of this.p2pPeers.values()) {
          if (peer.dc && peer.dc.readyState === 'open') peer.dc.send(raw);
        }
      }
    }

    handleIncomingActionAtHost(fromPlayerId, action) {
      if (!this.engine || !action || typeof action.actionType !== 'string') return;

      switch (action.actionType) {
        case 'sync_request': {
          // Jogador pediu o estado mais recente (ex: voltou do segundo plano)
          this.engine.emitState();
          break;
        }
        case 'hello_join': {
          this.engine.addOrReconnectPlayer({
            id: fromPlayerId,
            name: action.name,
            avatar: action.avatar,
            isHost: false,
            isSpectator: Boolean(action.isSpectator)
          });
          break;
        }
        case 'update_profile': {
          this.engine.updatePlayerProfile(fromPlayerId, action.name, action.avatar);
          break;
        }
        case 'submit_cards': {
          const res = this.engine.submitCards(fromPlayerId, action.instanceIds, action.blankTexts);
          if (!res.ok) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'judge_swap': {
          const res = this.engine.judgeSwapBadCards(fromPlayerId, action.instanceIds);
          if (!res.ok) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'reveal_submission': {
          const res = this.engine.revealSubmission(fromPlayerId, action.subId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'pick_winner': {
          const res = this.engine.pickWinner(fromPlayerId, action.subId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'cast_vote': {
          const res = this.engine.castVote(fromPlayerId, action.subId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'finish_voting': {
          const res = this.engine.finishVoting(fromPlayerId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'next_round': {
          this.engine.startNextRound(true);
          break;
        }
        case 'force_judging': {
          const res = this.engine.forceStartJudging(fromPlayerId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'skip_judge': {
          const res = this.engine.skipCurrentJudge(fromPlayerId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'kick_player': {
          const res = this.engine.kickPlayer(fromPlayerId, action.targetPlayerId);
          if (!res.ok && res.error) this.sendErrorToPeer(fromPlayerId, res.error);
          break;
        }
        case 'reaction': {
          this.engine.triggerReaction(fromPlayerId, action.subId, action.emoji);
          break;
        }
        default:
          break;
      }
    }

    sendErrorToPeer(targetPlayerId, message) {
      if (!message) return;
      if (targetPlayerId === this.playerId) {
        this.onError(message);
        return;
      }
      const payload = { kind: 'action_error', message };
      if (this.mode === 'lan' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'from_host', targetPlayerId, payload }));
      } else if (this.mode === 'p2p') {
        for (const peer of this.p2pPeers.values()) {
          if (peer.playerId === targetPlayerId && peer.dc && peer.dc.readyState === 'open') {
            peer.dc.send(JSON.stringify(payload));
          }
        }
      }
    }

    // ========================================================================
    // MODO 1: SALA WI-FI / HOTSPOT LOCAL (WebSocket LAN)
    // ========================================================================
    startLanHost({ name, avatar, isSpectator = false, customCards = [] }) {
      this.cleanupConnections();
      this.mode = 'lan';
      this.isHost = true;
      this.myProfile = { name, avatar, isSpectator };
      this.initHostEngine(customCards);
      this.engine.addOrReconnectPlayer({
        id: this.playerId,
        name,
        avatar,
        isHost: true,
        isSpectator
      });
      this.connectLanWebSocket(false);
    }

    joinLanRoom({ roomCode, name, avatar, isSpectator = false }) {
      this.cleanupConnections();
      this.mode = 'lan';
      this.isHost = false;
      this.roomCode = String(roomCode || '').toUpperCase().trim();
      this.myProfile = { name, avatar, isSpectator };
      this.connectLanWebSocket(false);
    }

    connectLanWebSocket(isReconnect = false) {
      if (this.wsReconnectTimer) {
        clearTimeout(this.wsReconnectTimer);
        this.wsReconnectTimer = null;
      }
      if (this.wsPingTimer) {
        clearInterval(this.wsPingTimer);
        this.wsPingTimer = null;
      }
      if (this.wsPongTimeout) {
        clearTimeout(this.wsPongTimeout);
        this.wsPongTimeout = null;
      }
      if (this.ws) {
        try {
          this.ws.onopen = null;
          this.ws.onmessage = null;
          this.ws.onclose = null;
          this.ws.onerror = null;
          this.ws.close();
        } catch (_) {}
        this.ws = null;
      }

      let wsUrl;
      if (this.remoteBaseUrl) {
        wsUrl = this.remoteBaseUrl.replace(/^http/i, 'ws');
      } else {
        const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        wsUrl = `${wsProto}//${location.host}`;
      }
      let socket;
      try {
        socket = new WebSocket(wsUrl);
      } catch (_) {
        this.onError('Servidor local não encontrado. Execute INICIAR_JOGO_OFFLINE.bat ou use o modo P2P Direto!');
        return;
      }

      this.ws = socket;
      this.onConnectionStatus('connecting');

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.onConnectionStatus('connected');
        if (this.wsPingTimer) clearInterval(this.wsPingTimer);
        this.wsPingTimer = setInterval(() => {
          if (this.ws === socket && socket.readyState === WebSocket.OPEN) {
            this.sendPingAndExpectPong();
          }
        }, 10000);

        if (this.isHost) {
          if (isReconnect && this.roomCode) {
            socket.send(
              JSON.stringify({
                type: 'reclaim_host',
                roomCode: this.roomCode,
                playerId: this.playerId
              })
            );
          } else {
            socket.send(
              JSON.stringify({
                type: 'create_room',
                playerId: this.playerId
              })
            );
          }
        } else {
          socket.send(
            JSON.stringify({
              type: 'join_room',
              roomCode: this.roomCode,
              playerId: this.playerId,
              payload: {
                name: this.myProfile.name,
                avatar: this.myProfile.avatar,
                isSpectator: this.myProfile.isSpectator
              }
            })
          );
        }
      };

      socket.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (_) {
          return;
        }

        if (msg.type === 'pong' || msg.type === 'sync_check') {
          if (this.wsPongTimeout) {
            clearTimeout(this.wsPongTimeout);
            this.wsPongTimeout = null;
          }
          // Se o servidor reportar uma versão de estado mais nova, pede ressincronização imediata!
          if (!this.isHost && typeof msg.version === 'number' && msg.version > this.lastStateVersion) {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'request_sync' }));
            }
          }
          return;
        }

        if (msg.type === 'room_created' || msg.type === 'host_reclaimed') {
          this.roomCode = msg.roomCode;
          if (Array.isArray(msg.lanIps)) this.lanIps = msg.lanIps;
          if (msg.port) this.lanPort = msg.port;
          this.onRoomReady({
            mode: 'lan',
            roomCode: this.roomCode,
            isHost: true,
            joinUrl: this.getShareableJoinUrl()
          });
          if (this.engine) this.engine.emitState();
          return;
        }

        if (msg.type === 'room_joined') {
          this.roomCode = msg.roomCode;
          this.onRoomReady({
            mode: 'lan',
            roomCode: this.roomCode,
            isHost: Boolean(msg.isHost),
            joinUrl: this.getShareableJoinUrl()
          });
          return;
        }

        if (msg.type === 'error_msg') {
          this.onError(msg.message || 'Erro ao entrar na sala.');
          return;
        }

        if (msg.type === 'peer_joined' && this.isHost && this.engine) {
          this.engine.addOrReconnectPlayer({
            id: msg.fromPlayerId,
            name: msg.payload?.name || 'Amigo',
            avatar: msg.payload?.avatar || '😈',
            isHost: false,
            isSpectator: Boolean(msg.payload?.isSpectator)
          });
          return;
        }

        if (msg.type === 'peer_disconnected' && this.isHost && this.engine) {
          this.engine.setPlayerConnected(msg.fromPlayerId, false);
          return;
        }

        if (msg.type === 'host_online' && !this.isHost) {
          this.sendAction({
            actionType: 'hello_join',
            name: this.myProfile.name,
            avatar: this.myProfile.avatar,
            isSpectator: this.myProfile.isSpectator
          });
          return;
        }

        if (msg.type === 'from_peer' && this.isHost) {
          this.handleIncomingActionAtHost(msg.fromPlayerId, msg.payload);
          return;
        }

        if (msg.type === 'host_msg' && !this.isHost) {
          this.handlePacketFromHost(msg.payload);
        }
      };

      socket.onclose = () => {
        if (this.mode !== 'lan' || !this.roomCode) return;
        this.onConnectionStatus('reconnecting');
        this.wsReconnectTimer = setTimeout(() => {
          if (this.mode === 'lan' && this.roomCode) {
            this.connectLanWebSocket(true);
          }
        }, 1800);
      };
    }

    handlePacketFromHost(payload) {
      if (!payload) return;
      if (payload.kind === 'state_sync') {
        const pub = payload.publicState;
        if (!pub) return;
        const ver = Number(pub.version || 0);
        // Ignora pacotes antigos / fora de ordem para nunca voltar para uma tela anterior!
        if (ver > 0 && ver < this.lastStateVersion) return;
        if (ver > this.lastStateVersion) this.lastStateVersion = ver;
        this.onPublicState(pub);
      } else if (payload.kind === 'private_sync') {
        this.onPrivateState(payload.privateState);
      } else if (payload.kind === 'reaction') {
        this.onReaction(payload.reaction);
      } else if (payload.kind === 'action_error') {
        this.onError(payload.message);
      }
    }

    // ========================================================================
    // MODO 2: CONEXÃO DIRETA P2P SÓ CELULARES (SEM PC! WebRTC Offline via QR)
    // ========================================================================
    startP2PHost({ name, avatar, customCards = [] }) {
      this.cleanupConnections();
      this.mode = 'p2p';
      this.isHost = true;
      this.roomCode = 'P2P';
      this.myProfile = { name, avatar, isSpectator: false };
      this.initHostEngine(customCards);
      this.engine.addOrReconnectPlayer({
        id: this.playerId,
        name,
        avatar,
        isHost: true,
        isSpectator: false
      });
      this.onConnectionStatus('connected');
      this.onRoomReady({
        mode: 'p2p',
        roomCode: 'P2P DIRETO',
        isHost: true,
        joinUrl: null
      });
      this.engine.emitState();
    }

    async createP2PInviteOffer() {
      const peerId = 'peer_' + Math.random().toString(36).slice(2, 8);
      const pc = new RTCPeerConnection({ iceServers: [] });
      const dc = pc.createDataChannel('fdp', { ordered: true });

      const peerRecord = { id: peerId, pc, dc, playerId: null };
      this.p2pPeers.set(peerId, peerRecord);

      this.bindHostP2PChannel(peerRecord);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.waitIceGathering(pc, 1600);

      const token = compressWebRTCSignal(pc.localDescription, 'offer');
      return { peerId, offerToken: token };
    }

    async completeP2PInviteWithAnswer(peerId, answerToken) {
      const peerRecord = this.p2pPeers.get(peerId);
      if (!peerRecord) throw new Error('Convite expirado. Gere um novo QR Code.');
      const answerDesc = decompressWebRTCSignal(answerToken);
      if (answerDesc.type !== 'answer') {
        throw new Error('Esse código é um Convite, não uma Resposta! Escaneie o QR do seu amigo.');
      }
      await peerRecord.pc.setRemoteDescription(answerDesc);
      return true;
    }

    bindHostP2PChannel(peerRecord) {
      const { dc, pc } = peerRecord;
      dc.onopen = () => {
        if (this.engine) this.engine.emitState();
      };
      dc.onmessage = (ev) => {
        let packet;
        try {
          packet = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (packet.playerId) {
          peerRecord.playerId = packet.playerId;
        }
        this.handleIncomingActionAtHost(packet.playerId || peerRecord.id, packet.action);
      };
      const onDisconnect = () => {
        if (peerRecord.playerId && this.engine) {
          this.engine.setPlayerConnected(peerRecord.playerId, false);
        }
      };
      dc.onclose = onDisconnect;
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
          onDisconnect();
        }
      };
    }

    async joinP2PWithOfferToken({ offerToken, name, avatar }) {
      this.cleanupConnections();
      this.mode = 'p2p';
      this.isHost = false;
      this.roomCode = 'P2P';
      this.myProfile = { name, avatar, isSpectator: false };

      const offerDesc = decompressWebRTCSignal(offerToken);
      if (offerDesc.type !== 'offer') {
        throw new Error('Código inválido: escaneie o QR de Convite do criador da sala.');
      }

      const pc = new RTCPeerConnection({ iceServers: [] });
      this.hostPeerConn = pc;

      pc.ondatachannel = (ev) => {
        const dc = ev.channel;
        this.hostDataChannel = dc;
        dc.onopen = () => {
          this.onConnectionStatus('connected');
          this.onRoomReady({
            mode: 'p2p',
            roomCode: 'P2P DIRETO',
            isHost: false
          });
          this.sendAction({
            actionType: 'hello_join',
            name: this.myProfile.name,
            avatar: this.myProfile.avatar,
            isSpectator: false
          });
        };
        dc.onmessage = (msgEv) => {
          try {
            this.handlePacketFromHost(JSON.parse(msgEv.data));
          } catch (_) {}
        };
        dc.onclose = () => {
          this.onConnectionStatus('disconnected');
        };
      };

      await pc.setRemoteDescription(offerDesc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await this.waitIceGathering(pc, 1600);

      const answerToken = compressWebRTCSignal(pc.localDescription, 'answer');
      return { answerToken };
    }

    waitIceGathering(pc, timeoutMs = 1500) {
      if (pc.iceGatheringState === 'complete') return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pc.removeEventListener('icegatheringstatechange', check);
          resolve();
        }, timeoutMs);
        const check = () => {
          if (pc.iceGatheringState === 'complete') {
            clearTimeout(timer);
            pc.removeEventListener('icegatheringstatechange', check);
            resolve();
          }
        };
        pc.addEventListener('icegatheringstatechange', check);
      });
    }

    // ========================================================================
    // MODO 3: PASSA O CELULAR (1 Único Celular na Roda, 100% Offline)
    // ========================================================================
    startPassAndPlay({ playersList, customCards = [] }) {
      this.cleanupConnections();
      this.mode = 'pass';
      this.isHost = true;
      this.roomCode = 'RODA';
      this.initHostEngine(customCards);

      playersList.forEach((pl, idx) => {
        this.engine.addOrReconnectPlayer({
          id: pl.id || `local_${idx + 1}`,
          name: pl.name,
          avatar: pl.avatar || '😈',
          isHost: idx === 0,
          isSpectator: false
        });
      });

      this.onConnectionStatus('connected');
      this.onRoomReady({
        mode: 'pass',
        roomCode: '1 CELULAR',
        isHost: true
      });
      this.engine.emitState();
    }

    // ========================================================================
    // Envio Unificado de Ações (Jogador -> Host)
    // ========================================================================
    sendAction(action, overridePlayerId = null) {
      const pid = overridePlayerId || this.playerId;

      if (this.isHost && this.engine) {
        this.handleIncomingActionAtHost(pid, action);
        return;
      }

      if (this.mode === 'lan' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'to_host', payload: action }));
      } else if (this.mode === 'p2p' && this.hostDataChannel && this.hostDataChannel.readyState === 'open') {
        this.hostDataChannel.send(JSON.stringify({ playerId: pid, action }));
      } else {
        this.onError('Reconectando à sala... aguarde 1 segundo e tente de novo.');
      }
    }

    cleanupConnections() {
      this.lastStateVersion = 0;
      if (this.wsReconnectTimer) {
        clearTimeout(this.wsReconnectTimer);
        this.wsReconnectTimer = null;
      }
      if (this.wsPongTimeout) {
        clearTimeout(this.wsPongTimeout);
        this.wsPongTimeout = null;
      }
      if (this.wsPingTimer) {
        clearInterval(this.wsPingTimer);
        this.wsPingTimer = null;
      }
      if (this.ws) {
        try {
          this.ws.onopen = null;
          this.ws.onmessage = null;
          this.ws.onclose = null;
          this.ws.onerror = null;
          this.ws.close();
        } catch (_) {}
        this.ws = null;
      }
      for (const peer of this.p2pPeers.values()) {
        try {
          peer.dc?.close();
          peer.pc?.close();
        } catch (_) {}
      }
      this.p2pPeers.clear();
      if (this.hostDataChannel) {
        try {
          this.hostDataChannel.close();
        } catch (_) {}
        this.hostDataChannel = null;
      }
      if (this.hostPeerConn) {
        try {
          this.hostPeerConn.close();
        } catch (_) {}
        this.hostPeerConn = null;
      }
      if (this.engine) {
        this.engine.clearRoundTimer();
        this.engine = null;
      }
    }
  }

  global.FDPTransport = FDPTransport;
})(typeof window !== 'undefined' ? window : globalThis);
