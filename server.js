/**
 * Servidor Local 100% Offline (Zero Dependências Externas)
 * - Serve o Web App / PWA para todos os celulares conectados no mesmo Wi-Fi ou Hotspot (sem precisar de internet)
 * - Implementa WebSocket RFC 6455 nativo para sincronizar salas em tempo real entre vários celulares
 * - Mantém salas vivas e permite reconexão instantânea se a tela do celular apagar
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec } = require('child_process');

let activePort = Number(process.env.PORT) || 3456;
const PUBLIC_DIR = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function getLocalIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const results = [];
  for (const [name, nets] of Object.entries(interfaces)) {
    if (!nets) continue;
    for (const net of nets) {
      const familyV4 = net.family === 'IPv4' || net.family === 4;
      if (familyV4 && !net.internal) {
        results.push({ name, address: net.address });
      }
    }
  }
  // Prioriza redes locais típicas (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  results.sort((a, b) => {
    const score = (ip) =>
      ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') || ip.startsWith('172.') ? 2 : 1;
    return score(b.address) - score(a.address);
  });
  return results;
}

// ============================================================================
// Gerenciador de Salas Relay (o Host da sala é autoritativo; o servidor roteia
// mensagens instantaneamente entre o Host e todos os celulares conectados,
// além de guardar o último snapshot público/individual para reconexão rápida)
// ============================================================================
const rooms = new Map(); // roomCode -> { code, hostClientId, hostPlayerId, clients: Map<clientId, wsClient>, playerToClient: Map<playerId, clientId>, createdAt, lastActivity }

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return 'FDP' + Math.floor(Math.random() * 9 + 1);
}

// Heartbeat do servidor (evita proxy do Render derrubar WebSockets ociosos
// e avisa qualquer celular que tenha perdido um pacote de atualização de fase!)
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.clients.size === 0) continue;
    const heartbeat = {
      type: 'sync_check',
      version: room.stateVersion || 0,
      ts: Date.now()
    };
    for (const peer of room.clients.values()) {
      wsSend(peer, heartbeat);
    }
  }
}, 12000).unref();

// Limpeza periódica de salas abandonadas (> 6 horas sem atividade)
setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.clients.size === 0 && room.lastActivity < cutoff) {
      rooms.delete(code);
    }
  }
}, 15 * 60 * 1000).unref();

// ============================================================================
// Implementação WebSocket RFC 6455 Nativa (sem depender de npm install)
// ============================================================================
function encodeWsFrame(payloadStr) {
  const payload = Buffer.from(payloadStr, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + Text frame
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodePongFrame(payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(2);
  header[0] = 0x8a; // FIN + Pong
  header[1] = Math.min(payload.length, 125);
  return Buffer.concat([header, payload.subarray(0, 125)]);
}

function wsSend(client, dataObj) {
  if (!client || client.closed || !client.socket || client.socket.destroyed) return;
  try {
    const json = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj);
    client.socket.write(encodeWsFrame(json));
  } catch (_) {
    // ignora erro de socket fechado
  }
}

function handleWsMessage(client, rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch (_) {
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'ping') {
    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    wsSend(client, {
      type: 'pong',
      ts: Date.now(),
      version: room ? room.stateVersion || 0 : 0
    });
    return;
  }

  // Pedido explícito de ressincronização (ex: celular voltou do segundo plano / WhatsApp)
  if (msg.type === 'request_sync') {
    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (!room) return;
    room.lastActivity = Date.now();
    if (room.lastPublicState) {
      wsSend(client, {
        type: 'host_msg',
        payload: { kind: 'state_sync', publicState: room.lastPublicState }
      });
    }
    const cachedPriv = room.lastPrivateStates && room.lastPrivateStates.get(client.playerId);
    if (cachedPriv) {
      wsSend(client, {
        type: 'host_msg',
        payload: { kind: 'private_sync', privateState: cachedPriv }
      });
    }
    // Pede ao Host para confirmar/reenviar caso tenha mudado algo
    const hostClient = room.clients.get(room.hostClientId);
    if (hostClient && hostClient.id !== client.id) {
      wsSend(hostClient, {
        type: 'from_peer',
        fromPlayerId: client.playerId,
        payload: { actionType: 'sync_request' }
      });
    }
    return;
  }

  // 1. Criar sala (Host)
  if (msg.type === 'create_room') {
    const desired = typeof msg.roomCode === 'string' ? msg.roomCode.toUpperCase().trim() : '';
    const code = desired && !rooms.has(desired) ? desired : generateRoomCode();
    const playerId = String(msg.playerId || client.id);

    const room = {
      code,
      hostClientId: client.id,
      hostPlayerId: playerId,
      clients: new Map([[client.id, client]]),
      playerToClient: new Map([[playerId, client.id]]),
      lastPublicState: null,
      lastPrivateStates: new Map(),
      stateVersion: 0,
      createdAt: Date.now(),
      lastActivity: Date.now()
    };
    rooms.set(code, room);
    client.roomCode = code;
    client.playerId = playerId;
    client.isHost = true;

    wsSend(client, {
      type: 'room_created',
      roomCode: code,
      playerId,
      lanIps: getLocalIPv4Addresses(),
      port: activePort
    });
    return;
  }

  // 2. Reconectar como Host de uma sala existente (ex: tela do host bloqueou e voltou)
  if (msg.type === 'reclaim_host') {
    const code = String(msg.roomCode || '').toUpperCase().trim();
    const playerId = String(msg.playerId || '');
    const room = rooms.get(code);

    if (room && room.hostPlayerId === playerId) {
      room.hostClientId = client.id;
      room.clients.set(client.id, client);
      room.playerToClient.set(playerId, client.id);
      room.lastActivity = Date.now();
      client.roomCode = code;
      client.playerId = playerId;
      client.isHost = true;

      wsSend(client, {
        type: 'host_reclaimed',
        roomCode: code,
        playerId,
        lanIps: getLocalIPv4Addresses(),
        port: activePort
      });

      // Avisa clientes conectados que o host voltou
      for (const [cid, peer] of room.clients.entries()) {
        if (cid !== client.id) {
          wsSend(peer, { type: 'host_online' });
        }
      }
      return;
    }

    // Se a sala não existia mais na memória do servidor, recria com o mesmo código!
    const newRoom = {
      code: code || generateRoomCode(),
      hostClientId: client.id,
      hostPlayerId: playerId || client.id,
      clients: new Map([[client.id, client]]),
      playerToClient: new Map([[playerId || client.id, client.id]]),
      lastPublicState: null,
      lastPrivateStates: new Map(),
      stateVersion: 0,
      createdAt: Date.now(),
      lastActivity: Date.now()
    };
    rooms.set(newRoom.code, newRoom);
    client.roomCode = newRoom.code;
    client.playerId = playerId || client.id;
    client.isHost = true;

    wsSend(client, {
      type: 'host_reclaimed',
      roomCode: newRoom.code,
      playerId: client.playerId,
      lanIps: getLocalIPv4Addresses(),
      port: activePort
    });
    return;
  }

  // 3. Entrar em uma sala existente (Jogador / Mesa TV)
  if (msg.type === 'join_room') {
    const code = String(msg.roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) {
      wsSend(client, {
        type: 'error_msg',
        code: 'ROOM_NOT_FOUND',
        message: `Sala "${code}" não encontrada. Confira o código de 4 letras!`
      });
      return;
    }

    const playerId = String(msg.playerId || client.id);
    // Se já havia um socket antigo desse mesmo playerId, fecha silenciosamente
    const oldCid = room.playerToClient.get(playerId);
    if (oldCid && oldCid !== client.id) {
      room.clients.delete(oldCid);
    }

    room.clients.set(client.id, client);
    room.playerToClient.set(playerId, client.id);
    room.lastActivity = Date.now();
    client.roomCode = code;
    client.playerId = playerId;
    client.isHost = room.hostPlayerId === playerId;
    if (client.isHost) {
      room.hostClientId = client.id;
    }

    wsSend(client, {
      type: 'room_joined',
      roomCode: code,
      playerId,
      isHost: client.isHost
    });

    // Envia imediatamente o último estado em cache do servidor para o jogador
    // nunca ficar preso numa tela antiga ao reconectar!
    if (room.lastPublicState) {
      wsSend(client, {
        type: 'host_msg',
        payload: { kind: 'state_sync', publicState: room.lastPublicState }
      });
    }
    const cachedPriv = room.lastPrivateStates && room.lastPrivateStates.get(playerId);
    if (cachedPriv) {
      wsSend(client, {
        type: 'host_msg',
        payload: { kind: 'private_sync', privateState: cachedPriv }
      });
    }

    // Encaminha pedido de entrada/sincronização ao Host da sala
    const hostClient = room.clients.get(room.hostClientId);
    if (hostClient && hostClient.id !== client.id) {
      wsSend(hostClient, {
        type: 'peer_joined',
        fromPlayerId: playerId,
        payload: msg.payload || {}
      });
    } else if (!hostClient) {
      wsSend(client, {
        type: 'host_offline_wait',
        message: 'Aguardando o criador da sala desbloquear a tela...'
      });
    }
    return;
  }

  // 4. Mensagem de um Jogador -> Host da Sala
  if (msg.type === 'to_host') {
    const room = rooms.get(client.roomCode);
    if (!room) {
      wsSend(client, {
        type: 'host_msg',
        payload: { kind: 'action_error', message: 'Sala não encontrada no servidor. Recarregue a página.' }
      });
      return;
    }
    room.lastActivity = Date.now();
    const hostClient = room.clients.get(room.hostClientId);
    if (hostClient) {
      wsSend(hostClient, {
        type: 'from_peer',
        fromPlayerId: client.playerId,
        payload: msg.payload
      });
    } else {
      wsSend(client, {
        type: 'host_msg',
        payload: { kind: 'action_error', message: 'Aguardando o criador da sala reconectar...' }
      });
    }
    return;
  }

  // 5. Mensagem do Host -> Todos na Sala (broadcast) ou Jogador Específico (direct)
  if (msg.type === 'from_host') {
    const room = rooms.get(client.roomCode);
    if (!room || room.hostClientId !== client.id) return;
    room.lastActivity = Date.now();

    // Atualiza o cache do servidor para ressincronização instantânea
    if (msg.payload && msg.payload.kind === 'state_sync' && msg.payload.publicState) {
      room.lastPublicState = msg.payload.publicState;
      const incomingVer = Number(msg.payload.publicState.version || 0);
      room.stateVersion = Math.max((room.stateVersion || 0) + (incomingVer ? 0 : 1), incomingVer);
    } else if (
      msg.payload &&
      msg.payload.kind === 'private_sync' &&
      msg.targetPlayerId &&
      msg.payload.privateState
    ) {
      room.lastPrivateStates.set(String(msg.targetPlayerId), msg.payload.privateState);
    }

    if (msg.targetPlayerId) {
      const targetCid = room.playerToClient.get(String(msg.targetPlayerId));
      const targetClient = targetCid ? room.clients.get(targetCid) : null;
      if (targetClient) {
        wsSend(targetClient, {
          type: 'host_msg',
          payload: msg.payload
        });
      }
    } else {
      // Broadcast para todos os outros celulares da sala
      for (const [cid, peer] of room.clients.entries()) {
        if (cid !== client.id) {
          wsSend(peer, {
            type: 'host_msg',
            payload: msg.payload
          });
        }
      }
    }
  }
}

function handleWsDisconnect(client) {
  if (client.closed) return;
  client.closed = true;
  if (!client.roomCode) return;

  const room = rooms.get(client.roomCode);
  if (!room) return;

  room.clients.delete(client.id);
  if (room.playerToClient.get(client.playerId) === client.id) {
    room.playerToClient.delete(client.playerId);
  }

  if (room.hostClientId === client.id) {
    room.hostClientId = null;
    for (const peer of room.clients.values()) {
      wsSend(peer, {
        type: 'host_temporarily_disconnected'
      });
    }
  } else if (room.hostClientId) {
    const hostClient = room.clients.get(room.hostClientId);
    if (hostClient) {
      wsSend(hostClient, {
        type: 'peer_disconnected',
        fromPlayerId: client.playerId
      });
    }
  }
}

function setupWebSocketConnection(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }

  const acceptKey = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n'
    ].join('\r\n')
  );

  socket.setNoDelay(true);

  const client = {
    id: crypto.randomBytes(8).toString('hex'),
    socket,
    roomCode: null,
    playerId: null,
    isHost: false,
    closed: false
  };

  let buffer = Buffer.alloc(0);
  let fragments = [];

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);

    while (buffer.length >= 2) {
      const firstByte = buffer[0];
      const secondByte = buffer[1];
      const fin = Boolean(firstByte & 0x80);
      const opcode = firstByte & 0x0f;
      const masked = Boolean(secondByte & 0x80);
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(2 * 1024 * 1024)) {
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      let payload;
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const raw = buffer.subarray(offset + 4, offset + 4 + payloadLen);
        payload = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = raw[i] ^ mask[i & 3];
        }
      } else {
        payload = buffer.subarray(offset, offset + payloadLen);
      }

      buffer = buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        // Close
        handleWsDisconnect(client);
        try {
          socket.end();
        } catch (_) {}
        return;
      } else if (opcode === 0x9) {
        // Ping -> Pong
        try {
          socket.write(encodePongFrame(payload));
        } catch (_) {}
      } else if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const fullText = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          try {
            handleWsMessage(client, fullText);
          } catch (err) {
            console.error('[WS] Erro ao processar mensagem:', err && err.message);
          }
        }
      }
    }
  });

  socket.on('close', () => handleWsDisconnect(client));
  socket.on('end', () => handleWsDisconnect(client));
  socket.on('error', () => handleWsDisconnect(client));
}

// ============================================================================
// Servidor HTTP (PWA + API /api/network-info para QR Code automático)
// ============================================================================
const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(parsedUrl.pathname);

  if (pathname === '/api/network-info') {
    const ips = getLocalIPv4Addresses();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(
      JSON.stringify({
        ok: true,
        serverMode: 'lan',
        port: activePort,
        ips,
        activeRooms: rooms.size
      })
    );
    return;
  }

  let safeRel = pathname === '/' ? '/index.html' : pathname;
  safeRel = path.normalize(safeRel).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safeRel);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Arquivo nao encontrado');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.on('upgrade', (req, socket) => {
  setupWebSocketConnection(req, socket);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    activePort += 1;
    setTimeout(() => server.listen(activePort, '0.0.0.0'), 80);
    return;
  }
  throw err;
});

server.listen(activePort, '0.0.0.0', () => {
  const ips = getLocalIPv4Addresses();
  const hostUrl = `http://localhost:${activePort}`;
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║   🔥 F.D.P. (+18) — SERVIDOR MULTI-CELULAR OFFLINE ATIVO! 🔥     ║');
  console.log('╠══════════════════════════════════════════════════════════════════╣');
  console.log(`║   No PC / Host:   ${hostUrl.padEnd(46, ' ')} ║`);
  if (ips.length > 0) {
    console.log('║                                                                  ║');
    console.log('║   📱 Nos celulares (mesmo Wi-Fi ou Roteador sem internet):       ║');
    for (const item of ips) {
      const url = `http://${item.address}:${activePort}`;
      console.log(`║   👉 ${url.padEnd(32, ' ')} (${item.name.slice(0, 22).padEnd(22, ' ')}) ║`);
    }
  } else {
    console.log('║   ⚠️ Conecte no Wi-Fi ou Roteador do celular para gerar o IP!    ║');
  }
  console.log('║                                                                  ║');
  console.log('║   DICA: Crie a sala e mostre o QR Code na tela pros amigos!      ║');
  console.log('╚══════════════════════════════════════════════════════════════════╝');
  console.log('');

  if (process.argv.includes('--open')) {
    const openUrl = hostUrl;
    if (process.platform === 'win32') {
      exec(`start "" "${openUrl}"`);
    } else if (process.platform === 'darwin') {
      exec(`open "${openUrl}"`);
    } else {
      exec(`xdg-open "${openUrl}"`);
    }
  }
});
