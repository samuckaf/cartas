/**
 * Controlador Principal de Interface Mobile — F.D.P. (+18) Offline
 */

(function () {
  const AVATARS = ['😈', '🔥', '🍆', '🍑', '💀', '🤡', '🍺', '🍷', '🐍', '🦊', '👽', '🤠', '💋', '💣'];
  const CUSTOM_CARDS_KEY = 'fdp_custom_cards_v1';

  const state = {
    avatarIndex: 0,
    lanAvailable: false,
    publicState: null,
    privateState: { hand: [], mySubmission: null },
    selectedCardIds: [], // instanceIds na ordem escolhida (1ª, 2ª, 3ª)
    blankTexts: {}, // { [instanceId]: "texto customizado" }
    pendingWildcardId: null,
    selectedWinningSubId: null,
    judgeSwapSelectedIds: new Set(),
    lastRoundNumber: 0,
    lastPhase: null,
    timerInterval: null,
    wakeLock: null,

    // Modo Passa o Celular (1 aparelho)
    passPlayersSetup: [
      { id: 'local_1', name: 'Jogador 1', avatar: '😈' },
      { id: 'local_2', name: 'Jogador 2', avatar: '🔥' },
      { id: 'local_3', name: 'Jogador 3', avatar: '🍑' }
    ],
    passActiveTurnIndex: 0,
    passCurrentPlayerId: null,
    passPrivacyUnlocked: false,

    // P2P QR Scanner
    activePeerInviteId: null,
    activeVideoStream: null,
    scanLoopActive: false,

    // Custom cards editor
    customCardType: 'white',
    deferredInstallPrompt: null
  };

  // ==========================================================================
  // Helpers DOM & Persistência Local
  // ==========================================================================
  const $ = (id) => document.getElementById(id);

  function ms(name, extraClass = '') {
    return `<span class="material-symbols-outlined ${extraClass}" aria-hidden="true">${name}</span>`;
  }

  const LEGACY_RX_MAP = {
    '😂': 'sentiment_very_satisfied',
    '💀': 'skull',
    '🔥': 'local_fire_department',
    '🤮': 'sick',
    '😈': 'mood_bad',
    '👏': 'thumb_up'
  };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  function copyTextSafe(text, successMsg = 'Copiado!') {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast(successMsg))
        .catch(() => fallbackCopy(text, successMsg));
      return;
    }
    fallbackCopy(text, successMsg);
  }

  function fallbackCopy(text, successMsg) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      document.execCommand('copy');
      ta.remove();
      showToast(successMsg);
    } catch (_) {
      showToast('Copie manualmente: ' + text);
    }
  }

  function shareRoomViaWhatsApp() {
    const url = transport.getShareableJoinUrl();
    const code = transport.roomCode || '';
    const isOnline = Boolean(transport.remoteBaseUrl) || /onrender\.com|github\.io/i.test(location.hostname);
    const msg = isOnline
      ? `Entra na nossa sala de F.D.P. (+18)!\nToque no link para jogar direto (Sala ${code}):\n${url}`
      : `Entra na nossa sala de F.D.P. (+18)!\n1. Conecte no mesmo Wi-Fi\n2. Toque no link para entrar direto na sala (${code}):\n${url}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
  }

  async function shareRoomNative() {
    const url = transport.getShareableJoinUrl();
    const code = transport.roomCode || '';
    const isOnline = Boolean(transport.remoteBaseUrl) || /onrender\.com|github\.io/i.test(location.hostname);
    const text = isOnline
      ? `Entra na nossa sala de F.D.P. (+18)! (Sala ${code})`
      : `Entra na nossa sala de F.D.P. (+18)! (Mesmo Wi-Fi — Sala ${code})`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'F.D.P. (+18)', text, url });
        return;
      } catch (_) {}
    }
    copyTextSafe(url, 'Link copiado! Cole no WhatsApp dos amigos.');
  }

  function showScreen(screenId) {
    const target = $(screenId);
    const alreadyActive = target && target.classList.contains('active');
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    target?.classList.add('active');
    // Só rola para o topo se realmente mudou de tela (evita jogar o Host pro topo ao mudar configurações!)
    if (!alreadyActive) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  function openModal(id) {
    $(id)?.classList.remove('hidden');
  }

  function closeModal(id) {
    $(id)?.classList.add('hidden');
  }

  function loadCustomCards() {
    try {
      const raw = localStorage.getItem(CUSTOM_CARDS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveCustomCards(list) {
    localStorage.setItem(CUSTOM_CARDS_KEY, JSON.stringify(list));
    updateCustomCardsCountUI();
  }

  function updateCustomCardsCountUI() {
    const list = loadCustomCards();
    $('custom-cards-count').textContent = String(list.length);
  }

  async function requestWakeLock() {
    if ('wakeLock' in navigator && !state.wakeLock) {
      try {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => {
          state.wakeLock = null;
        });
      } catch (_) {}
    }
  }

  function getPlayerProfile() {
    let name = $('input-player-name').value.trim();
    if (!name) {
      name = 'Amigo ' + Math.floor(Math.random() * 90 + 10);
      $('input-player-name').value = name;
    }
    localStorage.setItem('fdp_player_name', name);
    const avatar = AVATARS[state.avatarIndex] || '😈';
    localStorage.setItem('fdp_player_avatar', avatar);
    return { name, avatar };
  }

  // ==========================================================================
  // Inicialização do Transporte Unificado
  // ==========================================================================
  const transport = new window.FDPTransport({
    onRoomReady: (info) => {
      requestWakeLock();
      $('lobby-room-code').textContent = info.roomCode;
      $('game-room-label').textContent = `SALA ${info.roomCode}`;

      if (info.mode === 'lan') {
        $('lobby-p2p-panel').classList.add('hidden');
        const joinUrl = transport.getShareableJoinUrl();
        $('ingame-qr-url').textContent = joinUrl;
        $('ingame-qr-svg').classList.remove('hidden');
        $('ingame-share-row')?.classList.remove('hidden');
        $('btn-ingame-whatsapp')?.classList.remove('hidden');
        $('btn-ingame-p2p-add').classList.add('hidden');
        try {
          const qrSvg = window.OfflineQR.renderQRCodeSVG(joinUrl);
          $('ingame-qr-svg').innerHTML = qrSvg;
        } catch (_) {}
      } else if (info.mode === 'p2p') {
        $('ingame-qr-svg').classList.add('hidden');
        $('ingame-share-row')?.classList.add('hidden');
        $('btn-ingame-whatsapp')?.classList.add('hidden');
        $('ingame-qr-url').textContent = 'Modo Conexão Direta P2P (Sem PC)';
        if (info.isHost) {
          $('lobby-p2p-panel').classList.remove('hidden');
          $('btn-ingame-p2p-add').classList.remove('hidden');
        } else {
          $('lobby-p2p-panel').classList.add('hidden');
          $('btn-ingame-p2p-add').classList.add('hidden');
        }
        closeModal('modal-p2p');
        stopCameraScanner();
      } else {
        // Passa o celular
        $('lobby-p2p-panel').classList.add('hidden');
      }

      if (!state.publicState || state.publicState.phase === 'LOBBY') {
        showScreen('screen-lobby');
      }
    },

    onPublicState: (pub) => {
      const prevPhase = state.lastPhase;
      const prevRound = state.lastRoundNumber;
      state.publicState = pub;
      state.lastPhase = pub.phase;
      state.lastRoundNumber = pub.roundNumber;

      if (pub.roundNumber !== prevRound) {
        state.selectedCardIds = [];
        state.blankTexts = {};
        state.selectedWinningSubId = null;
        if (state.privateState) state.privateState.mySubmission = null;
        if (pub.roundNumber > 0) window.SFX.playNewRound();

        if (transport.mode === 'pass') {
          setupPassAndPlayTurnQueue(pub);
        }
      }

      if (pub.phase !== prevPhase) {
        // Fecha modais específicos da fase anterior para ninguém ficar travado
        if (pub.phase !== 'CHOOSING') {
          closeModal('modal-wildcard');
          closeModal('modal-judge-swap');
        }
        if (pub.phase === 'ROUND_RESULT' || pub.phase === 'GAME_OVER') {
          window.SFX.playWinRound();
        } else if (pub.phase === 'JUDGING' && transport.mode === 'pass') {
          if (pub.settings.votingMode) {
            const firstVoter = pub.players.find((p) => !p.isBot && !p.isSpectator);
            if (firstVoter) {
              triggerPassPrivacyScreen(firstVoter.id, firstVoter.name, 'Sua vez de votar na melhor resposta!');
            }
          } else {
            // Na hora do julgamento no modo Passa o Celular, passa para o F.D.P. da rodada!
            triggerPassPrivacyScreen(pub.judgeId, pub.judgeName, 'Você é o F.D.P. da vez! Hora de virar e julgar!');
          }
        }
      }

      if (pub.phase === 'LOBBY') {
        renderLobby(pub);
      } else {
        showScreen('screen-game');
        if (transport.mode === 'pass' && state.passCurrentPlayerId) {
          state.privateState = transport.engine.getPrivateStateForPlayer(state.passCurrentPlayerId);
        }
        renderGame(pub);
      }
    },

    onPrivateState: (priv) => {
      if (transport.mode === 'pass') return;
      state.privateState = priv || { hand: [], mySubmission: null };
      if (state.publicState && state.publicState.phase !== 'LOBBY') {
        renderGame(state.publicState);
      }
    },

    onReaction: (rx) => {
      window.SFX.playReaction();
      spawnFloatingReaction(rx.emoji, rx.senderName);
    },

    onError: (errMsg) => {
      showToast(errMsg);
    },

    onConnectionStatus: (st) => {
      const dot = $('conn-dot');
      if (!dot) return;
      dot.className = 'conn-dot ' + (st === 'connected' ? 'online' : 'reconnecting');
    },

    onPeerConnected: () => {
      showToast('Celular conectado na sala P2P!');
      closeModal('modal-p2p');
      stopCameraScanner();
    }
  });

  // ==========================================================================
  // Controle de Turnos no Modo "Passa o Celular" (1 Aparelho)
  // ==========================================================================
  function setupPassAndPlayTurnQueue(pub) {
    const candidates = pub.settings.votingMode
      ? pub.players.filter((p) => !p.isBot && !p.isSpectator)
      : pub.players.filter((p) => !p.isBot && !p.isSpectator && p.id !== pub.judgeId);
    if (candidates.length > 0) {
      const next = candidates[0];
      triggerPassPrivacyScreen(next.id, next.name, 'Sua vez de escolher suas cartas secretas!');
    }
  }

  function advancePassAndPlayPlayer(pub) {
    const candidates = pub.settings.votingMode
      ? pub.players.filter((p) => !p.isBot && !p.isSpectator)
      : pub.players.filter((p) => !p.isBot && !p.isSpectator && p.id !== pub.judgeId);
    const pending = candidates.find((p) => !p.hasSubmitted);
    if (pending) {
      triggerPassPrivacyScreen(pending.id, pending.name, 'Sua vez de escolher suas cartas secretas!');
    }
  }

  function advancePassAndPlayVoter(pub) {
    const votedSet = new Set(pub.votedPlayerIds || []);
    const pending = pub.players.find((p) => !p.isBot && !p.isSpectator && !votedSet.has(p.id));
    if (pending) {
      triggerPassPrivacyScreen(pending.id, pending.name, 'Sua vez de votar na melhor resposta!');
    }
  }

  function triggerPassPrivacyScreen(playerId, playerName, roleMsg) {
    state.passCurrentPlayerId = playerId;
    state.passPrivacyUnlocked = false;
    state.selectedCardIds = [];
    state.blankTexts = {};
    if (transport.engine) {
      state.privateState = transport.engine.getPrivateStateForPlayer(playerId);
    }
    $('privacy-target-name').textContent = `Passe o celular para ${playerName}`;
    $('privacy-target-role').textContent = roleMsg;
    $('pass-privacy-overlay').classList.remove('hidden');
  }

  function getEffectiveMyPlayerId() {
    if (transport.mode === 'pass') {
      return state.passCurrentPlayerId || state.publicState?.judgeId;
    }
    return transport.playerId;
  }

  // ==========================================================================
  // Renderização do Lobby
  // ==========================================================================
  function renderLobby(pub) {
    showScreen('screen-lobby');

    const humanCount = pub.players.filter((p) => !p.isBot && !p.isSpectator).length;
    $('lobby-player-count').textContent = String(humanCount);

    const isPassMode = transport.mode === 'pass';
    const playersHtml = pub.players
      .map((p) => {
        let tag = '';
        if (p.isHost) tag = `${ms('crown')} Criador`;
        else if (p.isSpectator) tag = `${ms('tv')} Mesa/TV`;
        else if (!p.connected) tag = `${ms('hourglass_empty')} Tela apagada`;
        else tag = isPassMode && !p.isBot ? `${ms('edit')} Editar` : 'Pronto';
        return `
          <div class="player-lobby-card ${p.connected ? '' : 'offline'}" data-edit-player="${isPassMode && !p.isBot ? escapeHtml(p.id) : ''}" style="${isPassMode && !p.isBot ? 'cursor: pointer;' : ''}">
            <span class="p-ava">${escapeHtml(p.avatar)}</span>
            <div class="p-info">
              <div class="p-name">${escapeHtml(p.name)}</div>
              <div class="p-tag">${tag}</div>
            </div>
          </div>
        `;
      })
      .join('');
    $('lobby-players-list').innerHTML = playersHtml;

    $('lobby-profile-edit-row')?.classList.toggle('hidden', isPassMode);
    $('pass-lobby-edit-hint')?.classList.toggle('hidden', !isPassMode);

    if (!isPassMode) {
      const myLobbyInput = $('input-lobby-name');
      const myLobbyAvatar = $('btn-lobby-avatar');
      const me = pub.players.find((p) => p.id === transport.playerId);
      if (myLobbyInput && document.activeElement !== myLobbyInput && me) {
        myLobbyInput.value = me.name;
      }
      if (myLobbyAvatar && me) {
        myLobbyAvatar.textContent = me.avatar || AVATARS[state.avatarIndex] || '😈';
      }
    }

    // Renderiza pacotes
    const customList = loadCustomCards();
    const allPacks = [
      ...window.FDP_CARDS.CARD_PACKS,
      ...(customList.length > 0
        ? [
            {
              id: 'custom',
              name: 'Cartas da Galera',
              icon: 'edit_note',
              badge: `${customList.length} CRIADAS`,
              description: 'Suas cartas personalizadas criadas neste celular.'
            }
          ]
        : [])
    ];

    const enabledSet = new Set(pub.settings.packs);
    const isHost = transport.isHost;

    // Para quem ENTROU na sala (não-Host), mostra apenas a lista limpa dos pacotes ativos (sem checkboxes)
    if (!isHost) {
      $('packs-selector').innerHTML = allPacks
        .filter((pk) => enabledSet.has(pk.id))
        .map(
          (pk) => `
          <div class="pack-item checked" style="cursor: default;">
            <div class="pack-meta">
              <div class="pack-title-line">
                <span>${ms(pk.icon || 'style')} ${escapeHtml(pk.name)}</span>
                <span class="pack-pill">${escapeHtml(pk.badge)}</span>
              </div>
              <p class="pack-desc">${escapeHtml(pk.description)}</p>
            </div>
          </div>
        `
        )
        .join('');
    } else {
      $('packs-selector').innerHTML = allPacks
        .map((pk) => {
          const checked = enabledSet.has(pk.id);
          return `
            <label class="pack-item ${checked ? 'checked' : ''}">
              <input
                type="checkbox"
                data-pack-id="${pk.id}"
                ${checked ? 'checked' : ''}
              />
              <div class="pack-meta">
                <div class="pack-title-line">
                  <span>${ms(pk.icon || 'style')} ${escapeHtml(pk.name)}</span>
                  <span class="pack-pill">${escapeHtml(pk.badge)}</span>
                </div>
                <p class="pack-desc">${escapeHtml(pk.description)}</p>
              </div>
            </label>
          `;
        })
        .join('');
    }

    // Contagem dinâmica de cartas ativas
    const bCount = window.FDP_CARDS.BLACK_CARDS.filter((c) => enabledSet.has(c.pack)).length;
    const wCount = window.FDP_CARDS.WHITE_CARDS.filter((c) => enabledSet.has(c.pack)).length;
    $('deck-counter-badge').textContent = `${bCount + wCount + (enabledSet.has('custom') ? customList.length : 0)} cartas`;

    $('sel-target-score').value = String(pub.settings.targetScore);
    $('sel-round-timer').value = String(pub.settings.roundTimerSec);
    $('sel-wildcards').value = String(pub.settings.blankWildcardsPerPlayer);
    $('chk-chaos-bot').checked = Boolean(pub.settings.chaosBot);
    $('chk-party-mode').checked = Boolean(pub.settings.partyMode);
    $('chk-voting-mode').checked = Boolean(pub.settings.votingMode);

    $('sel-target-score').disabled = !isHost;
    $('sel-round-timer').disabled = !isHost;
    $('sel-wildcards').disabled = !isHost;
    $('chk-chaos-bot').disabled = !isHost;
    $('chk-party-mode').disabled = !isHost;
    $('chk-voting-mode').disabled = !isHost;

    if (isHost) {
      $('btn-start-match').classList.remove('hidden');
      $('lobby-wait-host-msg').classList.add('hidden');
      $('btn-start-match').disabled = humanCount < 2;
      $('btn-start-match').innerHTML =
        humanCount < 2
          ? `${ms('hourglass_empty')} Conecte pelo menos mais 1 amigo...`
          : `${ms('local_fire_department')} DISTRIBUIR CARTAS (${humanCount} JOGADORES)`;
    } else {
      $('btn-start-match').classList.add('hidden');
      $('lobby-wait-host-msg').classList.remove('hidden');
    }
  }

  // ==========================================================================
  // Renderização da Partida (Carta Preta, Mão de 10 Cartas, Julgamento, Placar)
  // ==========================================================================
  function renderBlackCardTextHtml(blackText, previewCards = []) {
    if (!blackText) return '';
    let idx = 0;
    const hasBlanks = /_{3,}/.test(blackText);
    if (hasBlanks) {
      return escapeHtml(blackText).replace(/_{3,}/g, (match, offset) => {
        const c = previewCards[idx++];
        if (c) {
          const clean = c.text.replace(/\.$/, '');
          const adjusted = window.smartCaseForSlot
            ? window.smartCaseForSlot(blackText.slice(0, offset), clean)
            : clean;
          return `<span class="filled-answer">${escapeHtml(adjusted)}</span>`;
        }
        return `<span class="blank-slot">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>`;
      });
    }
    if (previewCards.length > 0) {
      const ans = previewCards.map((c) => `<span class="filled-answer">${escapeHtml(c.text)}</span>`).join(' + ');
      return `${escapeHtml(blackText)}<br/><br/>${ms('arrow_forward')} ${ans}`;
    }
    return escapeHtml(blackText);
  }

  function renderGame(pub) {
    const myId = getEffectiveMyPlayerId();
    const me = pub.players.find((p) => p.id === myId);
    const isVoting = Boolean(pub.settings.votingMode);
    const isJudge = !isVoting && pub.judgeId === myId;
    const isSpectator = Boolean(me?.isSpectator);

    $('my-score-badge').textContent = me ? String(me.score) : '0';
    $('round-number-label').textContent = `RODADA ${pub.roundNumber}`;
    $('judge-status-text').innerHTML = isVoting
      ? `${ms('how_to_vote')} <strong>Votação da Galera</strong>`
      : isJudge
      ? `${ms('crown')} <strong>VOCÊ é o F.D.P. (Juiz)!</strong>`
      : `${ms('crown')} F.D.P. da vez: <strong>${escapeHtml(pub.judgeName || '---')}</strong>`;

    // Timer da rodada
    updateTimerPill(pub.roundDeadline);

    // Carta Preta
    const bc = pub.currentBlackCard;
    if (bc) {
      const pick = bc.pick || 1;
      $('black-pick-badge').textContent = `ESCOLHA ${pick}`;
      if (bc.optionalArticle) $('black-article-badge').classList.remove('hidden');
      else $('black-article-badge').classList.add('hidden');

      if (bc.draw && bc.draw > 0) {
        $('black-draw-badge').textContent = `COMPRE ${bc.draw}`;
        $('black-draw-badge').classList.remove('hidden');
      } else {
        $('black-draw-badge').classList.add('hidden');
      }

      // Preview ao vivo das cartas selecionadas na frase preta!
      let previewCards = [];
      if (pub.phase === 'CHOOSING' && state.selectedCardIds.length > 0) {
        previewCards = state.selectedCardIds
          .map((instId) => {
            const c = (state.privateState.hand || []).find((x) => x.instanceId === instId);
            if (!c) return null;
            return {
              text: c.isBlank ? state.blankTexts[instId] || '...' : c.text
            };
          })
          .filter(Boolean);
      }
      $('black-card-text').innerHTML = renderBlackCardTextHtml(bc.text, previewCards);
    }

    // Faixa de status dos jogadores na rodada
    $('players-status-strip').innerHTML = pub.players
      .filter((p) => !p.isSpectator)
      .map((p) => {
        const pIsJudge = !isVoting && p.id === pub.judgeId;
        const doneStep =
          pub.phase === 'JUDGING' && isVoting
            ? (pub.votedPlayerIds || []).includes(p.id)
            : p.hasSubmitted;
        const cls = pIsJudge ? 'is-judge' : doneStep ? 'done' : '';
        const iconHtml = pIsJudge
          ? ms('crown')
          : doneStep
          ? ms('check_circle')
          : ms('hourglass_empty');
        return `<span class="status-pill ${cls}">${iconHtml} ${escapeHtml(p.avatar)} ${escapeHtml(p.name)} (${p.score})</span>`;
      })
      .join('');

    // Esconde todas as sub-visões e mostra a da fase atual
    $('phase-choosing-view').classList.add('hidden');
    $('phase-judging-view').classList.add('hidden');
    $('phase-result-view').classList.add('hidden');
    $('phase-gameover-view').classList.add('hidden');
    $('game-action-bar').classList.add('hidden');

    if (pub.phase === 'CHOOSING') {
      renderChoosingPhase(pub, me, isJudge, isSpectator);
    } else if (pub.phase === 'JUDGING') {
      renderJudgingPhase(pub, isJudge);
    } else if (pub.phase === 'ROUND_RESULT') {
      renderRoundResultPhase(pub, isJudge);
    } else if (pub.phase === 'GAME_OVER') {
      renderGameOverPhase(pub);
    }
  }

  function renderChoosingPhase(pub, me, isJudge, isSpectator) {
    $('phase-choosing-view').classList.remove('hidden');
    const required = pub.currentBlackCard?.pick || 1;
    const hasSubmitted = Boolean(me?.hasSubmitted);

    if (isSpectator) {
      $('judge-waiting-box').classList.remove('hidden');
      $('judge-waiting-box').querySelector('h3').innerHTML = `${ms('tv')} Modo Mesa / Telão`;
      $('judge-waiting-box').querySelector('p').textContent =
        'Os jogadores estão escolhendo as cartas secretas na tela dos seus celulares...';
      $('btn-open-judge-swap').classList.add('hidden');
      $('btn-force-judging').classList.add('hidden');
      $('submitted-waiting-box').classList.add('hidden');
      $('my-hand-section').classList.add('hidden');
      return;
    }

    if (isJudge) {
      $('judge-waiting-box').classList.remove('hidden');
      $('judge-waiting-box').querySelector('h3').textContent = 'Você é o F.D.P. desta rodada!';
      $('judge-waiting-box').querySelector('p').textContent =
        'Leia a Carta Preta em voz alta! Enquanto eles escolhem, você pode descartar cartas ruins da sua mão.';
      $('submitted-waiting-box').classList.add('hidden');
      $('my-hand-section').classList.add('hidden');

      if (me?.swappedThisRound) {
        $('btn-open-judge-swap').disabled = true;
        $('btn-open-judge-swap').innerHTML = `${ms('check_circle')} Cartas ruins já trocadas nesta rodada`;
      } else {
        $('btn-open-judge-swap').disabled = false;
        $('btn-open-judge-swap').classList.remove('hidden');
        $('btn-open-judge-swap').innerHTML = `${ms('delete_sweep')} Trocar Cartas Ruins da Minha Mão (Até 5)`;
      }

      if (pub.submissionsCount > 0 && transport.mode !== 'pass') {
        $('btn-force-judging').classList.remove('hidden');
      } else {
        $('btn-force-judging').classList.add('hidden');
      }
      return;
    }

    $('judge-waiting-box').classList.add('hidden');

    if (hasSubmitted) {
      $('submitted-waiting-box').classList.remove('hidden');
      $('my-hand-section').classList.add('hidden');
      const myCards = state.privateState.mySubmission || [];
      $('my-submitted-preview').innerHTML = myCards
        .map(
          (c, i) => `
          <div class="playing-card white-card" style="min-height: auto; cursor: default;">
            <div class="w-text">${required > 1 ? `(${i + 1}ª) ` : ''}${escapeHtml(c.text)}</div>
          </div>
        `
        )
        .join('');
      return;
    }

    // Mostra a mão de 10 cartas brancas para escolha
    $('submitted-waiting-box').classList.add('hidden');
    $('my-hand-section').classList.remove('hidden');

    $('hand-instruction').textContent =
      required === 1
        ? 'Sua Mão Secreta — Toque em 1 carta'
        : `Sua Mão Secreta — Escolha ${required} cartas NA ORDEM`;

    if (state.selectedCardIds.length > 0) {
      $('btn-clear-selection').classList.remove('hidden');
    } else {
      $('btn-clear-selection').classList.add('hidden');
    }

    const hand = state.privateState.hand || [];
    $('hand-cards-grid').innerHTML = hand
      .map((card) => {
        const orderIdx = state.selectedCardIds.indexOf(card.instanceId);
        const isSelected = orderIdx !== -1;
        const displayTxt =
          card.isBlank && state.blankTexts[card.instanceId]
            ? `"${state.blankTexts[card.instanceId]}"`
            : card.text;

        return `
          <button
            type="button"
            class="playing-card white-card ${card.isBlank ? 'wildcard' : ''} ${isSelected ? 'selected' : ''}"
            data-card-inst="${escapeHtml(card.instanceId)}"
          >
            ${
              isSelected
                ? `<span class="pick-order-badge">${required > 1 ? `${orderIdx + 1}ª` : ms('check')}</span>`
                : ''
            }
            <div class="w-text">${escapeHtml(displayTxt)}</div>
            <div class="w-footer">
              <span>${card.isBlank ? 'CORINGA' : 'F.D.P.'}</span>
              <span>18+</span>
            </div>
          </button>
        `;
      })
      .join('');

    if (state.selectedCardIds.length === required) {
      $('game-action-bar').classList.remove('hidden');
      $('selection-preview-line').textContent =
        required === 1
          ? 'Carta pronta para enviar em segredo!'
          : `${required} cartas selecionadas em ordem!`;
      $('btn-primary-game-action').innerHTML = `${ms('local_fire_department')} JOGAR CARTA(S) NA MESA`;
      $('btn-primary-game-action').onclick = () => confirmSubmitHandCards(pub);
    }
  }

  function handleHandCardTap(instanceId) {
    const pub = state.publicState;
    if (!pub || pub.phase !== 'CHOOSING') return;
    const required = pub.currentBlackCard?.pick || 1;
    const hand = state.privateState.hand || [];
    const card = hand.find((c) => c.instanceId === instanceId);
    if (!card) return;

    const existingIdx = state.selectedCardIds.indexOf(instanceId);
    if (existingIdx !== -1) {
      state.selectedCardIds.splice(existingIdx, 1);
      window.SFX.playTap();
      renderGame(pub);
      return;
    }

    // Se for Carta Coringa em branco, abre modal para digitar a frase absurda!
    if (card.isBlank && !state.blankTexts[instanceId]) {
      state.pendingWildcardId = instanceId;
      $('input-wildcard-text').value = '';
      openModal('modal-wildcard');
      setTimeout(() => $('input-wildcard-text').focus(), 80);
      return;
    }

    if (required === 1) {
      state.selectedCardIds = [instanceId];
    } else {
      if (state.selectedCardIds.length >= required) {
        state.selectedCardIds.shift();
      }
      state.selectedCardIds.push(instanceId);
    }

    window.SFX.playCardSelect();
    renderGame(pub);
  }

  function confirmSubmitHandCards(pub) {
    const myId = getEffectiveMyPlayerId();
    window.SFX.playSubmit();
    transport.sendAction(
      {
        actionType: 'submit_cards',
        instanceIds: state.selectedCardIds.slice(),
        blankTexts: { ...state.blankTexts }
      },
      myId
    );
    state.selectedCardIds = [];

    if (transport.mode === 'pass' && transport.engine) {
      const updatedPub = transport.engine.getPublicState();
      if (updatedPub.phase === 'CHOOSING') {
        advancePassAndPlayPlayer(updatedPub);
      }
    }
  }

  // ==========================================================================
  // Fase de Julgamento (Revelação Anônima + Reações + Escolha do Campeão)
  // ==========================================================================
  function formatFullSentenceHtml(blackText, cards) {
    const formatted = window.formatBlackWithWhiteCards(blackText, cards);
    return escapeHtml(formatted).replace(/\[\[(.*?)\]\]/g, '<strong>$1</strong>');
  }

  function renderJudgingPhase(pub, isJudge) {
    $('phase-judging-view').classList.remove('hidden');
    const subs = pub.submissions || [];
    const allRevealed = subs.length > 0 && subs.every((s) => s.revealed);

    const isVoting = Boolean(pub.settings.votingMode);
    const hasVoted = (pub.votedPlayerIds || []).includes(getEffectiveMyPlayerId());

    if (isVoting) {
      $('judging-title').innerHTML = hasVoted
        ? `${ms('check_circle')} Voto registrado! (${pub.votesCount || 0} votos)`
        : `${ms('how_to_vote')} Vote na Melhor (ou Pior) Resposta!`;
      $('judging-subtitle').textContent = hasVoted
        ? 'Aguardando os outros amigos votarem... a mais votada ganha o ponto!'
        : 'Toque na sua resposta favorita (não pode votar na sua!).';
    } else if (isJudge) {
      $('judging-title').innerHTML = allRevealed
        ? `${ms('crown')} Escolha a Melhor (ou Pior) Resposta!`
        : `${ms('crown')} Toque nas Cartas para Virar Uma por Uma!`;
      $('judging-subtitle').textContent = allRevealed
        ? 'Toque na sua favorita e confirme no botão abaixo.'
        : 'Leia cada resposta em voz alta para a roda enquanto vira.';
    } else {
      $('judging-title').innerHTML = `${ms('local_fire_department')} ${escapeHtml(pub.judgeName)} está julgando!`;
      $('judging-subtitle').textContent = allRevealed
        ? 'Mande reações para influenciar o F.D.P. da vez!'
        : 'Olhe na sua tela conforme as cartas são viradas ao vivo.';
    }

    $('submissions-grid').innerHTML = subs
      .map((sub) => {
        if (!sub.revealed) {
          return `
            <div
              class="submission-card face-down ${isJudge ? 'judge-clickable' : ''}"
              data-reveal-sub="${escapeHtml(sub.subId)}"
            >
              <div>${ms('style', 'ms-lg')}</div>
              <strong>RESPOSTA ANÔNIMA #${sub.index}</strong>
              <span style="font-size: 0.78rem;">
                ${isJudge ? `${ms('touch_app')} Toque para virar para todos!` : `Aguardando ${escapeHtml(pub.judgeName)} virar...`}
              </span>
            </div>
          `;
        }

        const isSelected = state.selectedWinningSubId === sub.subId;
        const answersHtml = sub.cards
          .map(
            (c, idx) =>
              `<div class="sub-answer-pill">${sub.cards.length > 1 ? `(${idx + 1}ª) ` : ''}${escapeHtml(c.text)}</div>`
          )
          .join('');

        return `
          <div
            class="submission-card revealed ${isSelected ? 'selected-winner' : ''}"
            data-pick-sub="${escapeHtml(sub.subId)}"
            style="${isJudge && allRevealed ? 'cursor: pointer;' : ''}"
          >
            <div class="sub-answers-list">${answersHtml}</div>
            <div class="sub-full-sentence">
              ${formatFullSentenceHtml(pub.currentBlackCard?.text || '', sub.cards)}
            </div>
            <div class="sub-bottom-bar">
              <span class="sub-number-tag">Resposta #${sub.index}${isVoting ? ` · ${ms('how_to_vote')} ${sub.voteCount || 0} voto(s)` : ''}</span>
              <div class="mini-rx-row">
                <button type="button" class="mini-rx-btn" data-rx-sub="${escapeHtml(sub.subId)}" data-rx="😂" title="Rindo">😂</button>
                <button type="button" class="mini-rx-btn" data-rx-sub="${escapeHtml(sub.subId)}" data-rx="💀" title="Morto">💀</button>
                <button type="button" class="mini-rx-btn" data-rx-sub="${escapeHtml(sub.subId)}" data-rx="🔥" title="Fogo">🔥</button>
                <button type="button" class="mini-rx-btn" data-rx-sub="${escapeHtml(sub.subId)}" data-rx="🤮" title="Nojo">🤮</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    if (isVoting && transport.isHost && (pub.votesCount || 0) > 0) {
      $('game-action-bar').classList.remove('hidden');
      $('selection-preview-line').textContent = `${pub.votesCount} voto(s) registrados até agora`;
      $('btn-primary-game-action').innerHTML = `${ms('stop_circle')} ENCERRAR VOTAÇÃO AGORA`;
      $('btn-primary-game-action').onclick = () => {
        transport.sendAction({ actionType: 'finish_voting' }, getEffectiveMyPlayerId());
      };
    } else if (!isVoting && isJudge && allRevealed && state.selectedWinningSubId) {
      $('game-action-bar').classList.remove('hidden');
      $('selection-preview-line').textContent = 'Tem certeza que essa foi a mais escrota?';
      $('btn-primary-game-action').innerHTML = `${ms('crown')} COROAR ESSA RESPOSTA (+1 PONTO)`;
      $('btn-primary-game-action').onclick = () => {
        const myId = getEffectiveMyPlayerId();
        transport.sendAction(
          {
            actionType: 'pick_winner',
            subId: state.selectedWinningSubId
          },
          myId
        );
      };
    }
  }

  function renderRoundResultPhase(pub, isJudge) {
    $('phase-result-view').classList.remove('hidden');
    const win = pub.lastWinner;
    if (win) {
      $('winner-avatar').textContent = win.playerAvatar || '😈';
      $('winner-name').textContent = win.isBot
        ? `${win.playerName} (HUMILHOU VOCÊS!)`
        : `${win.playerName} levou +1 ponto!`;
      $('winner-combo-preview').innerHTML = formatFullSentenceHtml(
        win.blackCard?.text || '',
        win.cards || []
      ).replace(/<strong>/g, '<span class="ans-highlight">').replace(/<\/strong>/g, '</span>');
    }

    const partyBanner = $('party-mode-banner');
    if (pub.settings.partyMode && win) {
      const dares = [
        'Modo Festa: Todos os perdedores da rodada tomam 1 gole!',
        'Modo Festa: O último lugar do placar paga uma prenda ou toma 2 goles!',
        'Modo Festa: Quem riu primeiro durante a leitura toma 1 gole!'
      ];
      partyBanner.innerHTML = win.isBot
        ? `${ms('smart_toy')} HUMILHAÇÃO! O Tiozão do Caos venceu — A MESA INTEIRA toma 2 goles!`
        : `${ms('sports_bar')} ${dares[pub.roundNumber % dares.length]}`;
      partyBanner.classList.remove('hidden');
    } else {
      partyBanner.classList.add('hidden');
    }
    const canAdvance = transport.isHost || isJudge;
    if (canAdvance) {
      $('game-action-bar').classList.remove('hidden');
      $('selection-preview-line').textContent = 'Todo mundo já comprou até ter 6 cartas de novo!';
      $('btn-primary-game-action').innerHTML = `${ms('arrow_forward')} PRÓXIMA RODADA`;
      $('btn-primary-game-action').onclick = () => {
        transport.sendAction({ actionType: 'next_round' }, getEffectiveMyPlayerId());
      };
    }
  }

  function renderGameOverPhase(pub) {
    $('phase-gameover-view').classList.remove('hidden');
    const sorted = pub.players
      .filter((p) => !p.isSpectator)
      .slice()
      .sort((a, b) => b.score - a.score);

    const champ = sorted[0];
    $('champion-title').textContent = champ
      ? `${champ.avatar} ${champ.name} venceu com ${champ.score} pts!`
      : 'Fim de Partida!';

    $('final-podium').innerHTML = sorted
      .map(
        (p, i) => `
        <div class="score-row">
          <span>${i === 0 ? ms('military_tech', 'ms-fill') : i === 1 ? ms('workspace_premium') : i === 2 ? ms('award_star') : '•'} ${escapeHtml(p.avatar)} ${escapeHtml(p.name)}</span>
          <span class="pts">${p.score} pts</span>
        </div>
      `
      )
      .join('');

    $('hall-of-shame-list').innerHTML = (pub.hallOfShame || [])
      .map(
        (item) => `
        <div class="hall-item">
          <div class="hall-winner-tag">Rodada ${item.roundNumber} · ${escapeHtml(item.playerAvatar)} ${escapeHtml(item.playerName)}</div>
          <div>${formatFullSentenceHtml(item.blackCard?.text || '', item.cards || [])}</div>
        </div>
      `
      )
      .join('');

    $('btn-play-again').classList.toggle('hidden', !transport.isHost);
  }

  // ==========================================================================
  // Reações Flutuantes e Timer
  // ==========================================================================
  function spawnFloatingReaction(iconOrEmoji) {
    const wrap = $('floating-reactions');
    const el = document.createElement('div');
    el.className = 'floating-emoji';
    el.style.left = `${12 + Math.random() * 72}%`;
    const iconToEmoji = {
      sentiment_very_satisfied: '😂',
      skull: '💀',
      local_fire_department: '🔥',
      sick: '🤮',
      mood_bad: '😈',
      thumb_up: '👏'
    };
    el.textContent = iconToEmoji[iconOrEmoji] || iconOrEmoji;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  function updateTimerPill(deadline) {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
    const pill = $('round-timer-pill');
    if (!deadline || state.publicState?.phase !== 'CHOOSING') {
      pill.classList.add('hidden');
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      pill.innerHTML = `${ms('timer')} ${rem}s`;
      pill.classList.remove('hidden');
      if (rem <= 0 && state.timerInterval) {
        clearInterval(state.timerInterval);
        state.timerInterval = null;
      }
    };
    tick();
    state.timerInterval = setInterval(tick, 500);
  }

  // ==========================================================================
  // Scanner de Câmera Universal para QR Code (Funciona no Android, iPhone Safari,
  // Firefox, Desktop e até em HTTP local via foto de fallback!)
  // ==========================================================================
  function decodeQRFromCanvasOrImage(source, width, height) {
    if (typeof window.jsQR !== 'function' || !width || !height) return null;
    const canvas = document.createElement('canvas');
    const maxDim = 720;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const result = window.jsQR(imgData.data, imgData.width, imgData.height, {
      inversionAttempts: 'attemptBoth'
    });
    return result && result.data ? result.data.trim() : null;
  }

  function triggerPhotoQRScanner(onCodeDetected, validatorFn) {
    const fileInput = $('qr-file-input');
    if (!fileInput) {
      showToast('Use o botão Copiar e Colar Código abaixo!');
      return;
    }
    fileInput.value = '';
    fileInput.onchange = () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        const decoded = decodeQRFromCanvasOrImage(img, img.naturalWidth, img.naturalHeight);
        if (decoded && validatorFn(decoded)) {
          window.SFX.playSubmit();
          onCodeDetected(decoded);
        } else {
          showToast('Nenhum QR Code válido encontrado na foto. Tente mais perto e com boa luz!');
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        showToast('Não foi possível ler a imagem. Tente novamente.');
      };
      img.src = objUrl;
    };
    fileInput.click();
  }

  async function startCameraScanner(videoEl, onCodeDetected, validatorFn = (raw) => raw.startsWith('FDP1:')) {
    stopCameraScanner();

    // Se o navegador não liberar vídeo ao vivo (ex: http://192.168.x.x ou file://),
    // abre automaticamente a câmera nativa de foto e decodifica com jsQR!
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Abrindo câmera nativa para fotografar o QR Code...');
      triggerPhotoQRScanner(onCodeDetected, validatorFn);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      state.activeVideoStream = stream;
      videoEl.srcObject = stream;
      videoEl.setAttribute('playsinline', 'true');
      videoEl.classList.remove('hidden');
      await videoEl.play();

      const nativeDetector =
        'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
      state.scanLoopActive = true;
      let lastScanTs = 0;

      const scanFrame = async (ts) => {
        if (!state.scanLoopActive) return;
        // Limita a ~8 leituras/seg para não esquentar o celular
        if (ts - lastScanTs >= 120 && videoEl.readyState >= 2) {
          lastScanTs = ts;
          try {
            let raw = null;
            if (nativeDetector) {
              const codes = await nativeDetector.detect(videoEl);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                raw = codes[0].rawValue.trim();
              }
            } else {
              raw = decodeQRFromCanvasOrImage(videoEl, videoEl.videoWidth, videoEl.videoHeight);
            }
            if (raw && validatorFn(raw)) {
              stopCameraScanner();
              window.SFX.playSubmit();
              onCodeDetected(raw);
              return;
            }
          } catch (_) {}
        }
        if (state.scanLoopActive) {
          requestAnimationFrame(scanFrame);
        }
      };
      requestAnimationFrame(scanFrame);
    } catch (_) {
      stopCameraScanner();
      showToast('Câmera ao vivo bloqueada — abrindo câmera nativa para ler a foto do QR!');
      triggerPhotoQRScanner(onCodeDetected, validatorFn);
    }
  }

  function stopCameraScanner() {
    state.scanLoopActive = false;
    if (state.activeVideoStream) {
      state.activeVideoStream.getTracks().forEach((t) => t.stop());
      state.activeVideoStream = null;
    }
    $('p2p-host-video')?.classList.add('hidden');
    $('p2p-guest-video')?.classList.add('hidden');
    $('home-qr-video')?.classList.add('hidden');
  }

  // ==========================================================================
  // Editor de Cartas Customizadas
  // ==========================================================================
  function renderSavedCustomCards() {
    const list = loadCustomCards();
    const container = $('custom-cards-saved-list');
    if (list.length === 0) {
      container.innerHTML = `<p class="subtle-hint" style="text-align:center;">Nenhuma carta criada ainda.</p>`;
      return;
    }
    container.innerHTML = list
      .slice()
      .reverse()
      .map(
        (c) => `
        <div class="custom-saved-item ${c.type === 'black' ? 'is-black' : 'is-white'}">
          <span>${c.type === 'black' ? '⬛ ' : '⬜ '}${escapeHtml(c.text)}</span>
          <button type="button" class="btn-link" data-del-custom="${escapeHtml(c.id)}">Excluir</button>
        </div>
      `
      )
      .join('');
  }

  // ==========================================================================
  // Eventos & Bindings de UI
  // ==========================================================================
  function bindEvents() {
    // Avatar Strip
    const savedName = localStorage.getItem('fdp_player_name') || '';
    const savedAvatar = localStorage.getItem('fdp_player_avatar') || '😈';
    $('input-player-name').value = savedName;
    const foundIdx = AVATARS.indexOf(savedAvatar);
    state.avatarIndex = foundIdx >= 0 ? foundIdx : 0;

    const renderAvatars = () => {
      $('btn-cycle-avatar').textContent = AVATARS[state.avatarIndex];
      $('avatar-strip').innerHTML = AVATARS.map(
        (av, idx) =>
          `<button type="button" class="avatar-chip ${idx === state.avatarIndex ? 'selected' : ''}" data-ava-idx="${idx}">${av}</button>`
      ).join('');
    };
    renderAvatars();

    $('btn-cycle-avatar').addEventListener('click', () => {
      state.avatarIndex = (state.avatarIndex + 1) % AVATARS.length;
      window.SFX.playTap();
      renderAvatars();
    });

    $('avatar-strip').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ava-idx]');
      if (!btn) return;
      state.avatarIndex = Number(btn.dataset.avaIdx);
      window.SFX.playTap();
      renderAvatars();
    });

    // Navegação Home -> Jogar
    $('btn-home-play')?.addEventListener('click', () => {
      window.SFX.playTap();
      showScreen('screen-play');
    });

    $('btn-back-home')?.addEventListener('click', () => {
      window.SFX.playTap();
      stopCameraScanner();
      showScreen('screen-home');
    });

    // Alternar entre Modo Online/Wi-Fi e Modo Offline na tela Jogar
    const setHomeMode = (mode) => {
      const isOnline = mode === 'online';
      $('btn-switch-online')?.classList.toggle('active', isOnline);
      $('btn-switch-offline')?.classList.toggle('active', !isOnline);
      $('panel-mode-online')?.classList.toggle('hidden', !isOnline);
      $('panel-mode-offline')?.classList.toggle('hidden', isOnline);
    };

    $('btn-switch-online')?.addEventListener('click', () => {
      window.SFX.playTap();
      setHomeMode('online');
    });
    $('btn-switch-offline')?.addEventListener('click', () => {
      window.SFX.playTap();
      setHomeMode('offline');
    });

    // Modo 1: Criar / Entrar Sala Online (Servidor Nuvem ou LAN Wi-Fi)
    const applySelectedServerMode = async () => {
      const sel = $('sel-online-server')?.value || 'online';
      if (sel === 'online') {
        transport.remoteBaseUrl = 'https://cartas-j03w.onrender.com';
        return { ok: true, serverMode: 'online', remoteUrl: transport.remoteBaseUrl };
      }
      transport.remoteBaseUrl = null;
      return await transport.detectLanServer();
    };

    $('sel-online-server')?.addEventListener('change', async () => {
      const sel = $('sel-online-server').value;
      const badge = $('network-badge');
      const badgeTxt = $('network-badge-text');
      if (sel === 'online') {
        transport.remoteBaseUrl = 'https://cartas-j03w.onrender.com';
        badge.className = 'network-badge lan-ready';
        badgeTxt.textContent = 'Servidor Online Ativo (4G / Qualquer Rede)';
      } else {
        transport.remoteBaseUrl = null;
        const lanInfo = await transport.detectLanServer();
        if (lanInfo) {
          badge.className = 'network-badge lan-ready';
          badgeTxt.textContent = 'Servidor Wi-Fi Local Ativo';
        } else {
          badge.className = 'network-badge';
          badgeTxt.textContent = 'Sem servidor local (use Servidor Online ou Offline)';
        }
      }
    });

    $('btn-create-lan').addEventListener('click', async () => {
      window.SFX.playTap();
      const lanInfo = await applySelectedServerMode();
      if (!lanInfo) {
        showToast('Servidor local não encontrado! Mude para "Servidor Online" acima.');
        return;
      }
      const profile = getPlayerProfile();
      const isSpectator = $('chk-tv-spectator').checked;
      transport.startLanHost({
        name: profile.name,
        avatar: profile.avatar,
        isSpectator,
        customCards: loadCustomCards()
      });
    });

    $('btn-join-lan').addEventListener('click', async () => {
      const code = $('input-join-code').value.trim().toUpperCase();
      if (code.length < 3) {
        showToast('Digite o código de 4 letras da sala!');
        return;
      }
      window.SFX.playTap();
      await applySelectedServerMode();
      const profile = getPlayerProfile();
      const isSpectator = $('chk-tv-spectator').checked;
      transport.joinLanRoom({
        roomCode: code,
        name: profile.name,
        avatar: profile.avatar,
        isSpectator
      });
    });

    $('btn-scan-room-qr')?.addEventListener('click', () => {
      window.SFX.playTap();
      startCameraScanner(
        $('home-qr-video'),
        async (raw) => {
          let code = '';
          let mode = null;
          try {
            if (raw.includes('?')) {
              const u = new URL(raw);
              code = (u.searchParams.get('sala') || '').toUpperCase().trim();
              mode = u.searchParams.get('modo');
            } else if (/^[A-Za-z0-9]{3,6}$/.test(raw)) {
              code = raw.toUpperCase();
            }
          } catch (_) {
            const match = raw.match(/sala=([A-Za-z0-9]+)/i);
            if (match) code = match[1].toUpperCase();
          }
          if (code) {
            if (mode === 'online' || mode === 'local') {
              const sel = $('sel-online-server');
              if (sel) sel.value = mode;
            }
            $('input-join-code').value = code;
            showToast(`Sala ${code} lida! Entrando...`);
            await applySelectedServerMode();
            const profile = getPlayerProfile();
            const isSpectator = $('chk-tv-spectator').checked;
            transport.joinLanRoom({
              roomCode: code,
              name: profile.name,
              avatar: profile.avatar,
              isSpectator
            });
          } else {
            showToast('QR Code não é de uma sala deste jogo.');
          }
        },
        (raw) => raw.includes('sala=') || /^[A-Za-z0-9]{3,6}$/.test(raw)
      );
    });

    // Modo 2: P2P Direto Só Celulares
    $('btn-create-p2p').addEventListener('click', () => {
      window.SFX.playTap();
      const profile = getPlayerProfile();
      transport.startP2PHost({
        name: profile.name,
        avatar: profile.avatar,
        customCards: loadCustomCards()
      });
    });

    const openHostP2PInviteModal = async () => {
      try {
        $('p2p-host-flow').classList.remove('hidden');
        $('p2p-guest-flow').classList.add('hidden');
        $('input-p2p-answer-token').value = '';
        openModal('modal-p2p');
        const { peerId, offerToken } = await transport.createP2PInviteOffer();
        state.activePeerInviteId = peerId;
        $('p2p-offer-qr').innerHTML = window.OfflineQR.renderQRCodeSVG(offerToken);
        $('btn-copy-p2p-offer').onclick = () => {
          copyTextSafe(offerToken, 'Código de convite copiado!');
        };
      } catch (err) {
        showToast('Erro ao gerar convite P2P: ' + err.message);
      }
    };

    $('btn-p2p-add-friend').addEventListener('click', openHostP2PInviteModal);
    $('btn-ingame-p2p-add').addEventListener('click', () => {
      closeModal('modal-room-qr');
      openHostP2PInviteModal();
    });

    $('btn-scan-answer-cam').addEventListener('click', () => {
      startCameraScanner($('p2p-host-video'), async (code) => {
        $('input-p2p-answer-token').value = code;
        await finalizeHostP2PAnswer(code);
      });
    });

    async function finalizeHostP2PAnswer(rawCode) {
      try {
        await transport.completeP2PInviteWithAnswer(state.activePeerInviteId, rawCode);
        showToast('Conectando ao celular do amigo... aguarde 1-2s.');
      } catch (err) {
        showToast(err.message || 'Código de resposta inválido.');
      }
    }

    $('btn-confirm-p2p-answer').addEventListener('click', () => {
      const token = $('input-p2p-answer-token').value.trim();
      if (!token) return;
      finalizeHostP2PAnswer(token);
    });

    $('btn-join-p2p').addEventListener('click', () => {
      window.SFX.playTap();
      getPlayerProfile();
      $('p2p-host-flow').classList.add('hidden');
      $('p2p-guest-flow').classList.remove('hidden');
      $('p2p-guest-step1').classList.remove('hidden');
      $('p2p-guest-step2').classList.add('hidden');
      $('input-p2p-offer-token').value = '';
      openModal('modal-p2p');
    });

    $('btn-scan-offer-cam').addEventListener('click', () => {
      startCameraScanner($('p2p-guest-video'), async (code) => {
        $('input-p2p-offer-token').value = code;
        await processGuestP2POffer(code);
      });
    });

    async function processGuestP2POffer(offerToken) {
      try {
        const profile = getPlayerProfile();
        const { answerToken } = await transport.joinP2PWithOfferToken({
          offerToken,
          name: profile.name,
          avatar: profile.avatar
        });
        $('p2p-guest-step1').classList.add('hidden');
        $('p2p-guest-step2').classList.remove('hidden');
        $('p2p-answer-qr').innerHTML = window.OfflineQR.renderQRCodeSVG(answerToken);
        $('btn-copy-p2p-answer').onclick = () => {
          copyTextSafe(answerToken, 'Resposta copiada! Envie para o Host colar.');
        };
      } catch (err) {
        showToast(err.message || 'Convite P2P inválido.');
      }
    }

    $('btn-process-p2p-offer').addEventListener('click', () => {
      const token = $('input-p2p-offer-token').value.trim();
      if (!token) return;
      processGuestP2POffer(token);
    });

    $('btn-close-p2p-modal').addEventListener('click', () => {
      stopCameraScanner();
      if (state.activePeerInviteId) {
        transport.cleanupPendingP2POffer(state.activePeerInviteId);
        state.activePeerInviteId = null;
      }
      closeModal('modal-p2p');
    });

    // Modo 3: Passa o Celular (1 Aparelho) — com seletor de emoji e edição clicando no jogador
    let passNewAvatarIdx = 0;
    const updatePassNewAvatarBtn = () => {
      const btn = $('btn-pass-new-avatar');
      if (btn) btn.textContent = AVATARS[passNewAvatarIdx];
    };
    $('btn-pass-new-avatar')?.addEventListener('click', () => {
      passNewAvatarIdx = (passNewAvatarIdx + 1) % AVATARS.length;
      window.SFX.playTap();
      updatePassNewAvatarBtn();
    });

    const renderPassSetupChips = () => {
      $('pass-players-chips').innerHTML = state.passPlayersSetup
        .map(
          (pl, idx) => `
          <span class="player-chip" style="cursor: pointer;" data-edit-pass="${idx}" title="Clique para editar nome ou emoji">
            <span data-cycle-pass-ava="${idx}" style="font-size: 1.15rem;">${escapeHtml(pl.avatar)}</span>
            <span>${escapeHtml(pl.name)}</span>
            <button type="button" data-del-pass="${idx}">${ms('close')}</button>
          </span>
        `
        )
        .join('');
    };

    $('btn-open-pass-setup').addEventListener('click', () => {
      const profile = getPlayerProfile();
      if (state.passPlayersSetup.length > 0 && state.passPlayersSetup[0].name === 'Jogador 1') {
        state.passPlayersSetup[0].name = profile.name;
        state.passPlayersSetup[0].avatar = profile.avatar;
      }
      passNewAvatarIdx = (state.passPlayersSetup.length) % AVATARS.length;
      updatePassNewAvatarBtn();
      renderPassSetupChips();
      openModal('modal-pass-setup');
    });

    $('btn-add-pass-player').addEventListener('click', () => {
      const name = $('input-pass-new-name').value.trim();
      if (!name) return;
      const ava = AVATARS[passNewAvatarIdx];
      state.passPlayersSetup.push({
        id: 'local_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
        name,
        avatar: ava
      });
      $('input-pass-new-name').value = '';
      passNewAvatarIdx = (passNewAvatarIdx + 1) % AVATARS.length;
      updatePassNewAvatarBtn();
      renderPassSetupChips();
    });

    $('pass-players-chips').addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-del-pass]');
      if (delBtn) {
        state.passPlayersSetup.splice(Number(delBtn.dataset.delPass), 1);
        renderPassSetupChips();
        return;
      }
      const avaBtn = e.target.closest('[data-cycle-pass-ava]');
      if (avaBtn) {
        const idx = Number(avaBtn.dataset.cyclePassAva);
        const pl = state.passPlayersSetup[idx];
        if (!pl) return;
        const curIdx = AVATARS.indexOf(pl.avatar);
        pl.avatar = AVATARS[(curIdx + 1) % AVATARS.length];
        window.SFX.playTap();
        renderPassSetupChips();
        return;
      }
      const chip = e.target.closest('[data-edit-pass]');
      if (chip) {
        const idx = Number(chip.dataset.editPass);
        const pl = state.passPlayersSetup[idx];
        if (!pl) return;
        const nextName = prompt('Novo nome do jogador:', pl.name);
        if (nextName && nextName.trim()) {
          pl.name = nextName.trim().slice(0, 18);
          renderPassSetupChips();
        }
      }
    });

    $('btn-start-pass-lobby').addEventListener('click', () => {
      if (state.passPlayersSetup.length < 2) {
        showToast('Adicione pelo menos 2 jogadores!');
        return;
      }
      closeModal('modal-pass-setup');
      transport.startPassAndPlay({
        playersList: state.passPlayersSetup,
        customCards: loadCustomCards()
      });
    });

    $('btn-unlock-turn').addEventListener('click', () => {
      window.SFX.playTap();
      state.passPrivacyUnlocked = true;
      $('pass-privacy-overlay').classList.add('hidden');
      if (state.publicState) renderGame(state.publicState);
    });

    // Configurações do Lobby (Host)
    $('packs-selector').addEventListener('change', () => {
      if (!transport.isHost || !transport.engine) return;
      const checked = Array.from($('packs-selector').querySelectorAll('input[type="checkbox"]:checked')).map(
        (el) => el.dataset.packId
      );
      if (checked.length === 0) {
        showToast('Mantenha pelo menos 1 baralho selecionado!');
        renderLobby(state.publicState);
        return;
      }
      transport.engine.updateSettings({ packs: checked });
    });

    const syncLobbyDropdowns = () => {
      if (!transport.isHost || !transport.engine) return;
      transport.engine.updateSettings({
        targetScore: Number($('sel-target-score').value),
        roundTimerSec: Number($('sel-round-timer').value),
        blankWildcardsPerPlayer: Number($('sel-wildcards').value),
        chaosBot: $('chk-chaos-bot').checked,
        partyMode: $('chk-party-mode').checked,
        votingMode: $('chk-voting-mode').checked
      });
    };

    $('sel-target-score').addEventListener('change', syncLobbyDropdowns);
    $('sel-round-timer').addEventListener('change', syncLobbyDropdowns);
    $('sel-wildcards').addEventListener('change', syncLobbyDropdowns);
    $('chk-chaos-bot').addEventListener('change', syncLobbyDropdowns);
    $('chk-party-mode').addEventListener('change', syncLobbyDropdowns);
    $('chk-voting-mode').addEventListener('change', syncLobbyDropdowns);

    $('btn-copy-url')?.addEventListener('click', () => {
      const txt = $('ingame-qr-url').textContent;
      copyTextSafe(txt, 'Link copiado! Mande pros amigos.');
    });

    $('btn-ingame-whatsapp')?.addEventListener('click', shareRoomViaWhatsApp);
    $('btn-native-share')?.addEventListener('click', shareRoomNative);

    $('btn-lobby-avatar')?.addEventListener('click', () => {
      state.avatarIndex = (state.avatarIndex + 1) % AVATARS.length;
      const newAvatar = AVATARS[state.avatarIndex];
      localStorage.setItem('fdp_player_avatar', newAvatar);
      $('btn-lobby-avatar').textContent = newAvatar;
      transport.myProfile.avatar = newAvatar;
      window.SFX.playTap();
      transport.sendAction({
        actionType: 'update_profile',
        name: $('input-lobby-name')?.value.trim() || transport.myProfile.name,
        avatar: newAvatar
      });
    });

    $('lobby-players-list')?.addEventListener('click', (e) => {
      if (transport.mode !== 'pass' || !transport.engine) return;
      const card = e.target.closest('[data-edit-player]');
      if (!card || !card.dataset.editPlayer) return;
      const pid = card.dataset.editPlayer;
      const pl = state.publicState?.players.find((p) => p.id === pid);
      if (!pl) return;
      if (e.target.classList.contains('p-ava')) {
        const curIdx = AVATARS.indexOf(pl.avatar);
        const nextAva = AVATARS[(curIdx + 1) % AVATARS.length];
        window.SFX.playTap();
        transport.engine.updatePlayerProfile(pid, pl.name, nextAva);
      } else {
        const nextName = prompt('Novo nome para ' + pl.name + ':', pl.name);
        if (nextName && nextName.trim()) {
          transport.engine.updatePlayerProfile(pid, nextName.trim().slice(0, 18), pl.avatar);
        }
      }
    });

    $('btn-save-lobby-name')?.addEventListener('click', () => {
      const newName = $('input-lobby-name')?.value.trim();
      if (!newName) {
        showToast('Digite um apelido válido!');
        return;
      }
      localStorage.setItem('fdp_player_name', newName);
      if ($('input-player-name')) $('input-player-name').value = newName;
      transport.myProfile.name = newName;
      transport.sendAction({
        actionType: 'update_profile',
        name: newName,
        avatar: AVATARS[state.avatarIndex] || '😈'
      });
      showToast(`Apelido atualizado para ${newName}!`);
    });

    $('btn-lobby-qr')?.addEventListener('click', () => {
      if (transport.mode === 'pass') {
        showToast('Modo 1 Celular na Roda ativo.');
        return;
      }
      if (!transport.isHost && transport.mode === 'lan') {
        showToast(`Código da sala: ${transport.roomCode}`);
        return;
      }
      openModal('modal-room-qr');
    });

    $('btn-start-match').addEventListener('click', () => {
      if (!transport.isHost || !transport.engine) return;
      transport.engine.setCustomCards(loadCustomCards());
      const res = transport.engine.startGame();
      if (!res.ok) showToast(res.error);
    });

    const resetLocalRoomUIState = () => {
      state.publicState = null;
      state.privateState = { hand: [], mySubmission: null };
      state.selectedCardIds = [];
      state.blankTexts = {};
      state.selectedWinningSubId = null;
      state.lastPhase = null;
      state.lastRoundNumber = 0;
      state.passCurrentPlayerId = null;
    };

    $('btn-leave-lobby').addEventListener('click', () => {
      transport.cleanupConnections();
      resetLocalRoomUIState();
      showScreen('screen-home');
    });

    $('btn-game-leave').addEventListener('click', () => {
      if (confirm('Sair da partida atual e voltar ao menu inicial?')) {
        transport.cleanupConnections();
        resetLocalRoomUIState();
        $('pass-privacy-overlay').classList.add('hidden');
        showScreen('screen-home');
      }
    });

    // Interações de Cartas na Mão
    $('hand-cards-grid').addEventListener('click', (e) => {
      const cardBtn = e.target.closest('[data-card-inst]');
      if (!cardBtn) return;
      handleHandCardTap(cardBtn.dataset.cardInst);
    });

    $('btn-clear-selection').addEventListener('click', () => {
      state.selectedCardIds = [];
      if (state.publicState) renderGame(state.publicState);
    });

    // Carta Coringa Modal
    $('btn-confirm-wildcard').addEventListener('click', () => {
      const txt = $('input-wildcard-text').value.trim();
      if (!txt) {
        showToast('Escreva alguma coisa absurda primeiro!');
        return;
      }
      const instId = state.pendingWildcardId;
      if (instId) {
        state.blankTexts[instId] = txt;
        closeModal('modal-wildcard');
        handleHandCardTap(instId);
      }
    });

    // Troca de Cartas Ruins do Juiz
    $('btn-open-judge-swap').addEventListener('click', () => {
      state.judgeSwapSelectedIds.clear();
      renderJudgeSwapModal();
      openModal('modal-judge-swap');
    });

    function renderJudgeSwapModal() {
      const hand = (state.privateState.hand || []).filter((c) => !c.isBlank);
      $('judge-swap-grid').innerHTML = hand
        .map((card) => {
          const sel = state.judgeSwapSelectedIds.has(card.instanceId);
          return `
            <button
              type="button"
              class="playing-card white-card ${sel ? 'selected' : ''}"
              data-swap-inst="${escapeHtml(card.instanceId)}"
            >
              ${sel ? `<span class="pick-order-badge">${ms('delete')}</span>` : ''}
              <div class="w-text">${escapeHtml(card.text)}</div>
            </button>
          `;
        })
        .join('');
    }

    $('judge-swap-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-swap-inst]');
      if (!btn) return;
      const id = btn.dataset.swapInst;
      if (state.judgeSwapSelectedIds.has(id)) {
        state.judgeSwapSelectedIds.delete(id);
      } else {
        if (state.judgeSwapSelectedIds.size >= 5) {
          showToast('Máximo de 5 cartas por troca!');
          return;
        }
        state.judgeSwapSelectedIds.add(id);
      }
      window.SFX.playTap();
      renderJudgeSwapModal();
    });

    $('btn-confirm-judge-swap').addEventListener('click', () => {
      if (state.judgeSwapSelectedIds.size === 0) {
        showToast('Selecione pelo menos 1 carta para descartar.');
        return;
      }
      transport.sendAction(
        {
          actionType: 'judge_swap',
          instanceIds: Array.from(state.judgeSwapSelectedIds)
        },
        getEffectiveMyPlayerId()
      );
      closeModal('modal-judge-swap');
      showToast('Cartas descartadas e novas compradas!');
    });

    $('btn-force-judging').addEventListener('click', () => {
      transport.sendAction({ actionType: 'force_judging' }, getEffectiveMyPlayerId());
    });

    // Interações na Mesa de Julgamento (Virar Carta, Reagir, Escolher Vencedora)
    $('submissions-grid').addEventListener('click', (e) => {
      const rxBtn = e.target.closest('[data-rx-sub]');
      if (rxBtn) {
        e.stopPropagation();
        transport.sendAction(
          {
            actionType: 'reaction',
            subId: rxBtn.dataset.rxSub,
            emoji: rxBtn.dataset.rx
          },
          getEffectiveMyPlayerId()
        );
        return;
      }

      const pub = state.publicState;
      if (!pub || pub.phase !== 'JUDGING') return;
      const myId = getEffectiveMyPlayerId();

      // No modo Votação da Galera, qualquer jogador pode tocar em uma carta para votar!
      if (pub.settings.votingMode) {
        const pickEl = e.target.closest('[data-pick-sub]');
        if (pickEl) {
          window.SFX.playSubmit();
          transport.sendAction(
            {
              actionType: 'cast_vote',
              subId: pickEl.dataset.pickSub
            },
            myId
          );
          if (transport.mode === 'pass' && transport.engine) {
            const updatedPub = transport.engine.getPublicState();
            if (updatedPub.phase === 'JUDGING') {
              advancePassAndPlayVoter(updatedPub);
            }
          }
        }
        return;
      }

      if (pub.judgeId !== myId) return;

      const revealEl = e.target.closest('[data-reveal-sub]');
      if (revealEl) {
        window.SFX.playFlip();
        transport.sendAction(
          {
            actionType: 'reveal_submission',
            subId: revealEl.dataset.revealSub
          },
          myId
        );
        return;
      }

      const pickEl = e.target.closest('[data-pick-sub]');
      if (pickEl) {
        const allRevealed = (pub.submissions || []).every((s) => s.revealed);
        if (!allRevealed) {
          showToast('Vire todas as respostas na mesa antes de escolher a vencedora!');
          return;
        }
        state.selectedWinningSubId = pickEl.dataset.pickSub;
        window.SFX.playCardSelect();
        renderGame(pub);
      }
    });

    // Reações na tela de resultado
    document.querySelector('.reaction-bar-center')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rx]');
      if (!btn) return;
      transport.sendAction(
        {
          actionType: 'reaction',
          subId: null,
          emoji: btn.dataset.rx
        },
        getEffectiveMyPlayerId()
      );
    });

    $('btn-play-again').addEventListener('click', () => {
      if (!transport.isHost || !transport.engine) return;
      transport.engine.startGame();
    });

    // Placar, Controles do Host, Som e QR durante a partida
    $('btn-open-scoreboard').addEventListener('click', () => {
      const pub = state.publicState;
      if (!pub) return;
      const sorted = pub.players
        .filter((p) => !p.isSpectator)
        .slice()
        .sort((a, b) => b.score - a.score);
      $('scoreboard-list').innerHTML = sorted
        .map(
          (p) => `
          <div class="score-row">
            <span>${escapeHtml(p.avatar)} ${escapeHtml(p.name)} ${p.id === pub.judgeId ? ms('crown') : ''}</span>
            <span style="display:flex; align-items:center; gap:8px;">
              <span class="pts">${p.score} pts</span>
              ${
                transport.isHost && p.id !== transport.playerId && !p.isBot
                  ? `<button type="button" class="btn-link" data-kick-id="${escapeHtml(p.id)}" title="Remover jogador">${ms('close')}</button>`
                  : ''
              }
            </span>
          </div>
        `
        )
        .join('');
      $('host-controls-box').classList.toggle('hidden', !transport.isHost);
      openModal('modal-scoreboard');
    });

    $('scoreboard-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-kick-id]');
      if (!btn || !transport.isHost) return;
      if (confirm('Remover este jogador da sala?')) {
        transport.sendAction({ actionType: 'kick_player', targetPlayerId: btn.dataset.kickId });
        closeModal('modal-scoreboard');
      }
    });

    $('btn-host-skip-judge').addEventListener('click', () => {
      if (!transport.isHost) return;
      transport.sendAction({ actionType: 'skip_judge' });
      closeModal('modal-scoreboard');
      showToast('⏭️ Rodada avançada para o próximo F.D.P.!');
    });

    // Compartilhar Hall da Vergonha
    const buildHallSummaryText = () => {
      const pub = state.publicState;
      if (!pub) return '';
      const lines = ['*HALL DA VERGONHA — F.D.P. (+18)*', ''];
      (pub.hallOfShame || []).forEach((item) => {
        const sentence = window.formatBlackWithWhiteCards(item.blackCard?.text || '', item.cards || []).replace(
          /\[\[(.*?)\]\]/g,
          '*$1*'
        );
        lines.push(`• *${item.playerName}*: ${sentence}`);
      });
      return lines.join('\n');
    };

    $('btn-copy-hall')?.addEventListener('click', () => {
      copyTextSafe(buildHallSummaryText(), 'Hall da Vergonha copiado!');
    });

    $('btn-share-hall-whatsapp')?.addEventListener('click', () => {
      window.open(`https://wa.me/?text=${encodeURIComponent(buildHallSummaryText())}`, '_blank');
    });

    $('btn-game-qr').addEventListener('click', () => {
      if (transport.mode === 'pass') {
        showToast('Modo 1 Celular na Roda ativo.');
        return;
      }
      openModal('modal-room-qr');
    });

    const updateSoundBtns = () => {
      const iconHtml = window.SFX.enabled ? ms('volume_up') : ms('volume_off');
      $('btn-toggle-sound-lobby').innerHTML = iconHtml;
      $('btn-toggle-sound-game').innerHTML = iconHtml;
    };
    updateSoundBtns();
    $('btn-toggle-sound-lobby').addEventListener('click', () => {
      window.SFX.toggle();
      updateSoundBtns();
    });
    $('btn-toggle-sound-game').addEventListener('click', () => {
      window.SFX.toggle();
      updateSoundBtns();
    });

    // Modais: Custom Cards & Regras
    $('btn-open-custom-cards').addEventListener('click', () => {
      renderSavedCustomCards();
      openModal('modal-custom-cards');
    });

    $('tab-custom-white').addEventListener('click', () => {
      state.customCardType = 'white';
      $('tab-custom-white').classList.add('active');
      $('tab-custom-black').classList.remove('active');
      $('custom-black-hint').classList.add('hidden');
      $('input-custom-card-text').placeholder = 'Ex: O histórico de pesquisa do Pedro às 3h da manhã';
    });

    $('tab-custom-black').addEventListener('click', () => {
      state.customCardType = 'black';
      $('tab-custom-black').classList.add('active');
      $('tab-custom-white').classList.remove('active');
      $('custom-black-hint').classList.remove('hidden');
      $('input-custom-card-text').placeholder = 'Ex: O maior segredo da nossa turma envolve ___ e ___.';
    });

    $('btn-save-custom-card').addEventListener('click', () => {
      let txt = $('input-custom-card-text').value.trim();
      if (!txt) return;
      let pick = 1;
      if (state.customCardType === 'black') {
        txt = txt.replace(/_{2,}/g, '________');
        const matches = txt.match(/________/g);
        pick = matches ? Math.min(3, matches.length) : 1;
      }
      const list = loadCustomCards();
      list.push({
        id: 'cust_' + Date.now(),
        type: state.customCardType,
        text: txt,
        pick
      });
      saveCustomCards(list);
      $('input-custom-card-text').value = '';
      renderSavedCustomCards();
      window.SFX.playSubmit();
      showToast('Carta salva no baralho da galera!');
    });

    $('custom-cards-saved-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-custom]');
      if (!btn) return;
      const id = btn.dataset.delCustom;
      const filtered = loadCustomCards().filter((c) => c.id !== id);
      saveCustomCards(filtered);
      renderSavedCustomCards();
    });

    $('btn-export-custom-cards')?.addEventListener('click', () => {
      const list = loadCustomCards();
      if (list.length === 0) {
        showToast('Crie pelo menos 1 carta antes de exportar!');
        return;
      }
      copyTextSafe(JSON.stringify(list), 'Baralho customizado copiado! Mande pros amigos importarem.');
    });

    $('btn-import-custom-cards')?.addEventListener('click', () => {
      const raw = prompt('Cole aqui o código do baralho exportado pelo seu amigo:');
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw.trim());
        if (!Array.isArray(parsed)) throw new Error('Formato inválido');
        const current = loadCustomCards();
        const merged = [...current];
        let added = 0;
        for (const item of parsed) {
          if (item && typeof item.text === 'string' && (item.type === 'black' || item.type === 'white')) {
            merged.push({
              id: 'cust_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              type: item.type,
              text: item.text.slice(0, 160),
              pick: item.pick || 1
            });
            added++;
          }
        }
        saveCustomCards(merged);
        renderSavedCustomCards();
        showToast(`${added} cartas importadas com sucesso!`);
      } catch (_) {
        showToast('Código inválido! Confira se copiou tudo certinho.');
      }
    });

    $('btn-open-rules').addEventListener('click', () => openModal('modal-rules'));

    // Fechar qualquer modal pelo botão X ou clicando no backdrop
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          stopCameraScanner();
          backdrop.classList.add('hidden');
        }
      });
    });

    // Instalação PWA na Tela Inicial do Celular
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('btn-install-pwa').classList.remove('hidden');
    });

    $('btn-install-pwa').addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('btn-install-pwa').classList.add('hidden');
    });
  }

  // ==========================================================================
  // Boot Inicial & Detecção Automática de QR Code (?sala=XXXX)
  // ==========================================================================
  async function init() {
    updateCustomCardsCountUI();
    bindEvents();

    // Registra Service Worker para cache 100% offline quando em HTTPS ou localhost
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    const lanInfo = await transport.detectLanServer();
    const badge = $('network-badge');
    const badgeTxt = $('network-badge-text');

    if (lanInfo) {
      state.lanAvailable = true;
      badge.className = 'network-badge lan-ready';
      if (lanInfo.serverMode === 'online') {
        badgeTxt.textContent = 'Servidor Online Ativo (4G / Qualquer Rede)';
      } else {
        const ipLabel = lanInfo.ips && lanInfo.ips[0] ? `${lanInfo.ips[0].address}:${lanInfo.port}` : 'Ativo';
        badgeTxt.textContent = `Servidor Wi-Fi Ativo (${ipLabel})`;
      }
    } else {
      badge.className = 'network-badge';
      badgeTxt.textContent = 'Modo App Offline Ativo (P2P Direto ou 1 Celular)';
    }

    // Se o amigo acabou de escanear o QR Code da Sala (?sala=XXXX), já preenche o código e destaca!
    const params = new URLSearchParams(location.search);
    const roomParam = params.get('sala');
    const modeParam = params.get('modo');
    if (roomParam) {
      $('btn-switch-online')?.click();
      if (modeParam === 'online' || modeParam === 'local') {
        const sel = $('sel-online-server');
        if (sel) sel.value = modeParam;
      }
      $('input-join-code').value = roomParam.toUpperCase().slice(0, 4);
      showScreen('screen-play');
      showToast(`Sala ${roomParam.toUpperCase()} detectada! Escolha seu apelido e toque em "Entrar na Sala".`);
      $('input-player-name').focus();
    }
  }

  init();
})();
