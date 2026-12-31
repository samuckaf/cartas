/**
 * Motor Autoritativo de Regras — F.D.P. (Foi De Propósito) +18
 * Funciona de forma idêntica nos 3 modos:
 *   1. Sala Local Wi-Fi / Hotspot (vários celulares via WebSocket LAN)
 *   2. Sala Direta P2P Só Celulares (WebRTC via QR Code Offline ou Código)
 *   3. Modo Passa o Celular (1 aparelho na roda)
 */

(function (global) {
  const HAND_SIZE = 6;
  const BOT_ID = '__chaos_bot__';

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function uid(prefix = 'id') {
    return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
  }

  class FDPGameEngine {
    constructor(options = {}) {
      this.onStateChange = options.onStateChange || (() => {});
      this.onReaction = options.onReaction || (() => {});
      this.customCards = Array.isArray(options.customCards) ? options.customCards : [];
      this.timerHandle = null;

      this.resetToLobby();
    }

    resetToLobby() {
      this.clearRoundTimer();
      this.stateVersion = (this.stateVersion || 0) + 1;
      this.phase = 'LOBBY'; // LOBBY | CHOOSING | JUDGING | ROUND_RESULT | GAME_OVER
      this.roundNumber = 0;
      this.players = []; // { id, name, avatar, score, isHost, isBot, isSpectator, connected, hand: [], swappedThisRound }
      this.judgeIndex = 0;
      this.currentBlackCard = null;
      this.submissions = []; // { subId, playerId, cards: [{id, text, isBlank}], revealed: false }
      this.lastWinner = null; // { playerId, playerName, playerAvatar, cards, blackCard }
      this.hallOfShame = []; // histórico das melhores combinações da partida
      this.roundDeadline = null;

      this.settings = {
        packs: ['proibidao', 'sexo_vicios', 'caos_absurdos', 'brasil_insalubre', 'amizade_toxica', 'historia_famosos', 'custom'],
        targetScore: 5, // 0 = infinito ("Até cansar")
        roundTimerSec: 0, // 0 = sem tempo, 45, 60, 90
        blankWildcardsPerPlayer: 1, // cartas coringas "Escreva na hora!"
        chaosBot: false, // Bot do Caos ("Tiozão Aleatório") — ativado automaticamente se só houver 2 humanos
        partyMode: false, // Modo Festa / Prenda (+18 Drinking Game)
        votingMode: false // Modo Votação da Galera (mais votado ganha o ponto)
      };

      this.votes = {}; // playerId -> subId (usado quando votingMode = true)

      this.blackDeck = [];
      this.blackDiscard = [];
      this.whiteDeck = [];
      this.whiteDiscard = [];
    }

    setCustomCards(customCards) {
      this.customCards = Array.isArray(customCards) ? customCards : [];
    }

    updateSettings(partial) {
      if (this.phase !== 'LOBBY') return;
      if (partial.packs && Array.isArray(partial.packs) && partial.packs.length > 0) {
        this.settings.packs = partial.packs;
      }
      if (typeof partial.targetScore === 'number') {
        this.settings.targetScore = partial.targetScore;
      }
      if (typeof partial.roundTimerSec === 'number') {
        this.settings.roundTimerSec = partial.roundTimerSec;
      }
      if (typeof partial.blankWildcardsPerPlayer === 'number') {
        this.settings.blankWildcardsPerPlayer = Math.max(0, Math.min(5, partial.blankWildcardsPerPlayer));
      }
      if (typeof partial.chaosBot === 'boolean') {
        this.settings.chaosBot = partial.chaosBot;
      }
      if (typeof partial.partyMode === 'boolean') {
        this.settings.partyMode = partial.partyMode;
      }
      if (typeof partial.votingMode === 'boolean') {
        this.settings.votingMode = partial.votingMode;
      }
      this.emitState();
    }

    addOrReconnectPlayer({ id, name, avatar, isHost = false, isSpectator = false }) {
      const cleanName = String(name || 'Jogador').trim().slice(0, 20) || 'Jogador';
      const cleanAvatar = String(avatar || '😈');

      let existing = this.players.find((p) => p.id === id);
      if (existing) {
        existing.name = cleanName;
        existing.avatar = cleanAvatar;
        existing.connected = true;
        if (isHost) existing.isHost = true;
        this.emitState();
        return existing;
      }

      const player = {
        id: id || uid('p'),
        name: cleanName,
        avatar: cleanAvatar,
        score: 0,
        isHost: Boolean(isHost),
        isBot: false,
        isSpectator: Boolean(isSpectator),
        connected: true,
        hand: [],
        swappedThisRound: false
      };

      this.players.push(player);

      // Se a partida já começou e um amigo entrou atrasado, já compra 10 cartas e participa!
      if (this.phase !== 'LOBBY' && !player.isSpectator) {
        this.giveBlankWildcards(player, Math.min(1, this.settings.blankWildcardsPerPlayer));
        this.replenishPlayerHand(player, HAND_SIZE);
      }

      this.emitState();
      return player;
    }

    setPlayerConnected(playerId, connected) {
      const p = this.players.find((pl) => pl.id === playerId);
      if (!p) return;
      p.connected = Boolean(connected);
      this.emitState();
    }

    updatePlayerProfile(playerId, name, avatar) {
      const p = this.players.find((pl) => pl.id === playerId);
      if (!p) return;
      const cleanName = String(name || '').trim().slice(0, 18);
      if (cleanName) p.name = cleanName;
      if (avatar) p.avatar = String(avatar);
      this.emitState();
    }

    removePlayer(playerId) {
      const idx = this.players.findIndex((p) => p.id === playerId);
      if (idx === -1) return;
      const wasJudge = !this.settings.votingMode && this.getActiveHumanPlayers()[this.judgeIndex]?.id === playerId;
      this.players.splice(idx, 1);
      this.submissions = this.submissions.filter((s) => s.playerId !== playerId);
      if (this.votes && this.votes[playerId]) {
        delete this.votes[playerId];
      }

      if (this.phase !== 'LOBBY') {
        const humans = this.getActiveHumanPlayers();
        if (humans.length < 2) {
          this.phase = 'LOBBY';
          this.clearRoundTimer();
        } else if (wasJudge) {
          this.judgeIndex = this.judgeIndex % humans.length;
          this.startNextRound(false);
          return;
        } else if (this.phase === 'CHOOSING') {
          this.checkAllSubmitted();
        } else if (this.phase === 'JUDGING' && this.settings.votingMode) {
          if (this.submissions.length === 0) {
            this.startNextRound(false);
            return;
          }
          if (Object.keys(this.votes || {}).length >= humans.length) {
            this.finishVoting();
            return;
          }
        }
      }
      this.emitState();
    }

    getActiveHumanPlayers() {
      return this.players.filter((p) => !p.isBot && !p.isSpectator);
    }

    getHumanPlayerNames() {
      const names = this.getActiveHumanPlayers().map((p) => p.name);
      return names.length > 0 ? names : ['Fulano', 'Ciclano'];
    }

    resolveDynamicPlayerPlaceholders(text) {
      if (!text || !text.includes('{JOGADOR')) return text;
      const names = shuffleArray(this.getHumanPlayerNames());
      const p1 = names[0] || 'Alguém da roda';
      const p2 = names[1] || names[0] || 'Outro amigo';
      return text.replace(/\{JOGADOR\}/g, p1).replace(/\{JOGADOR2\}/g, p2);
    }

    buildDecks() {
      const source = global.FDP_CARDS || { BLACK_CARDS: [], WHITE_CARDS: [] };
      const enabled = new Set(this.settings.packs);

      let blacks = source.BLACK_CARDS.filter((c) => enabled.has(c.pack)).map((c) => ({ ...c }));
      let whites = source.WHITE_CARDS.filter((c) => enabled.has(c.pack)).map((c) => ({ ...c }));

      if (enabled.has('custom') && this.customCards.length > 0) {
        for (const c of this.customCards) {
          if (c.type === 'black') {
            blacks.push({
              id: c.id || uid('cb'),
              pack: 'custom',
              text: c.text,
              pick: c.pick || 1,
              draw: c.pick === 3 ? 2 : 0,
              optionalArticle: true
            });
          } else {
            whites.push({
              id: c.id || uid('cw'),
              pack: 'custom',
              text: c.text
            });
          }
        }
      }

      // Garantia mínima caso desmarquem quase tudo
      if (blacks.length < 10) {
        blacks = source.BLACK_CARDS.map((c) => ({ ...c }));
      }
      if (whites.length < 40) {
        whites = source.WHITE_CARDS.map((c) => ({ ...c }));
      }

      this.blackDeck = shuffleArray(blacks);
      this.blackDiscard = [];
      this.whiteDeck = shuffleArray(whites);
      this.whiteDiscard = [];
    }

    drawBlackCard() {
      if (this.blackDeck.length === 0) {
        this.blackDeck = shuffleArray(this.blackDiscard);
        this.blackDiscard = [];
      }
      const raw = this.blackDeck.pop();
      if (!raw) return null;
      return {
        ...raw,
        text: this.resolveDynamicPlayerPlaceholders(raw.text)
      };
    }

    drawWhiteCard() {
      if (this.whiteDeck.length === 0) {
        if (this.whiteDiscard.length === 0) return null;
        // Só começa a repetir quando todas as cartas do baralho já tiverem sido usadas!
        this.whiteDeck = shuffleArray(this.whiteDiscard);
        this.whiteDiscard = [];
      }
      const raw = this.whiteDeck.pop();
      if (!raw) return null;
      return {
        ...raw,
        instanceId: uid('wc'),
        text: this.resolveDynamicPlayerPlaceholders(raw.text),
        isBlank: false
      };
    }

    giveBlankWildcards(player, count) {
      for (let i = 0; i < count; i++) {
        player.hand.push({
          id: `blank_${uid('w')}`,
          instanceId: uid('wc_blank'),
          pack: 'wildcard',
          text: 'CARTA CORINGA — Escreva na hora o que quiser!',
          isBlank: true
        });
      }
    }

    replenishPlayerHand(player, targetCount = HAND_SIZE) {
      while (player.hand.length < targetCount) {
        const card = this.drawWhiteCard();
        if (!card) break;
        player.hand.push(card);
      }
    }

    ensureChaosBot(shouldExist) {
      const existingIdx = this.players.findIndex((p) => p.id === BOT_ID);
      if (shouldExist && existingIdx === -1) {
        this.players.push({
          id: BOT_ID,
          name: 'Tiozão do Caos (Bot)',
          avatar: '🤖',
          score: 0,
          isHost: false,
          isBot: true,
          isSpectator: false,
          connected: true,
          hand: [],
          swappedThisRound: false
        });
      } else if (!shouldExist && existingIdx !== -1) {
        this.players.splice(existingIdx, 1);
      }
    }

    startGame() {
      const humans = this.getActiveHumanPlayers();
      if (humans.length < 2) {
        return { ok: false, error: 'Conecte pelo menos 2 jogadores para iniciar!' };
      }

      // Se só há 2 jogadores humanos, ativa o Bot do Caos automaticamente para ter disputa anônima no julgamento!
      const useBot = this.settings.chaosBot || humans.length === 2;
      this.ensureChaosBot(useBot);

      this.buildDecks();
      this.roundNumber = 0;
      this.hallOfShame = [];
      this.lastWinner = null;

      // Escolhe aleatoriamente o primeiro F.D.P. da mesa
      this.judgeIndex = Math.floor(Math.random() * humans.length);

      for (const p of this.players) {
        p.score = 0;
        p.hand = [];
        if (!p.isBot && !p.isSpectator) {
          this.giveBlankWildcards(p, this.settings.blankWildcardsPerPlayer);
          this.replenishPlayerHand(p, HAND_SIZE);
        }
      }

      this.startNextRound(false);
      return { ok: true };
    }

    getCurrentJudge() {
      const humans = this.getActiveHumanPlayers();
      if (humans.length === 0) return null;
      this.judgeIndex = this.judgeIndex % humans.length;
      return humans[this.judgeIndex];
    }

    startNextRound(advanceJudge = true) {
      this.clearRoundTimer();
      const humans = this.getActiveHumanPlayers();
      if (humans.length < 2) {
        this.phase = 'LOBBY';
        this.emitState();
        return;
      }

      if (advanceJudge) {
        this.judgeIndex = (this.judgeIndex + 1) % humans.length;
      }

      this.roundNumber += 1;
      this.submissions = [];
      this.votes = {};
      this.lastWinner = null;

      if (this.currentBlackCard) {
        this.blackDiscard.push(this.currentBlackCard);
      }
      this.currentBlackCard = this.drawBlackCard();

      const judge = this.getCurrentJudge();
      const extraDraw = this.currentBlackCard?.draw || 0;

      for (const p of humans) {
        p.swappedThisRound = false;
        this.replenishPlayerHand(p, HAND_SIZE);
        // Regra oficial: cartas "COMPRE 2, ESCOLHA 3" dão +2 cartas para quem vai responder
        if (extraDraw > 0 && (this.settings.votingMode || p.id !== judge.id)) {
          for (let i = 0; i < extraDraw; i++) {
            const extra = this.drawWhiteCard();
            if (extra) p.hand.push(extra);
          }
        }
      }

      // Se o Bot do Caos estiver ativo, ele já joga cartas aleatórias do topo do baralho!
      const bot = this.players.find((p) => p.id === BOT_ID);
      if (bot && this.currentBlackCard) {
        const botCards = [];
        for (let i = 0; i < (this.currentBlackCard.pick || 1); i++) {
          const c = this.drawWhiteCard();
          if (c) botCards.push({ id: c.id, instanceId: c.instanceId, text: c.text, isBlank: false });
        }
        if (botCards.length > 0) {
          // Toda vez que o jogador usa carta(s), já recebe nova(s) para manter a mão com 6 cartas
      this.replenishPlayerHand(player, HAND_SIZE);

      this.submissions.push({
            subId: uid('sub'),
            playerId: BOT_ID,
            cards: botCards,
            revealed: false
          });
        }
      }

      this.phase = 'CHOOSING';

      if (this.settings.roundTimerSec > 0) {
        this.roundDeadline = Date.now() + this.settings.roundTimerSec * 1000;
        this.timerHandle = setTimeout(() => {
          this.handleRoundTimerExpired();
        }, this.settings.roundTimerSec * 1000);
      } else {
        this.roundDeadline = null;
      }

      this.emitState();
    }

    clearRoundTimer() {
      if (this.timerHandle) {
        clearTimeout(this.timerHandle);
        this.timerHandle = null;
      }
      this.roundDeadline = null;
    }

    handleRoundTimerExpired() {
      if (this.phase !== 'CHOOSING') return;
      const judge = this.getCurrentJudge();
      const humans = this.getActiveHumanPlayers();
      const pickCount = this.currentBlackCard?.pick || 1;

      // Quem não enviou a tempo joga cartas aleatórias da própria mão no desespero!
      for (const p of humans) {
        if (!this.settings.votingMode && p.id === judge?.id) continue;
        const already = this.submissions.some((s) => s.playerId === p.id);
        if (!already && p.hand.length >= pickCount) {
          const nonBlanks = p.hand.filter((c) => !c.isBlank);
          const pool = nonBlanks.length >= pickCount ? nonBlanks : p.hand;
          const chosen = shuffleArray(pool).slice(0, pickCount);
          const chosenIds = chosen.map((c) => c.instanceId);
          this.submitCards(p.id, chosenIds, {});
        }
      }

      if (this.phase === 'CHOOSING' && this.submissions.length > 0) {
        this.enterJudgingPhase();
      }
    }

    skipCurrentJudge(requesterId) {
      const requester = this.players.find((p) => p.id === requesterId);
      if (!requester || !requester.isHost) {
        return { ok: false, error: 'Apenas o criador da sala pode pular o Juiz.' };
      }
      if (this.phase === 'LOBBY' || this.phase === 'GAME_OVER') {
        return { ok: false, error: 'Só é possível pular durante uma rodada ativa.' };
      }
      this.startNextRound(true);
      return { ok: true };
    }

    kickPlayer(requesterId, targetPlayerId) {
      const requester = this.players.find((p) => p.id === requesterId);
      if (!requester || !requester.isHost) {
        return { ok: false, error: 'Apenas o criador da sala pode remover jogadores.' };
      }
      if (requesterId === targetPlayerId) {
        return { ok: false, error: 'Você não pode remover a si mesmo.' };
      }
      this.removePlayer(targetPlayerId);
      return { ok: true };
    }

    /**
     * Regra oficial F.D.P.: Enquanto você é o F.D.P. da vez (Juiz), pode descartar
     * cartas horríveis da sua mão uma vez na rodada e comprar novas!
     */
    judgeSwapBadCards(playerId, instanceIds) {
      if (this.phase !== 'CHOOSING') return { ok: false, error: 'Só é possível trocar durante a escolha.' };
      const judge = this.getCurrentJudge();
      if (!judge || judge.id !== playerId) return { ok: false, error: 'Apenas o F.D.P. da rodada pode trocar cartas agora.' };
      if (judge.swappedThisRound) return { ok: false, error: 'Você já trocou suas cartas ruins nesta rodada!' };
      if (!Array.isArray(instanceIds) || instanceIds.length === 0) return { ok: false, error: 'Selecione ao menos 1 carta.' };

      const toRemove = new Set(instanceIds.slice(0, 5));
      const kept = [];
      let removedCount = 0;

      for (const card of judge.hand) {
        if (toRemove.has(card.instanceId) && !card.isBlank) {
          this.whiteDiscard.push(card);
          removedCount++;
        } else {
          kept.push(card);
        }
      }

      if (removedCount === 0) return { ok: false, error: 'Cartas coringas não precisam ser descartadas.' };

      judge.hand = kept;
      this.replenishPlayerHand(judge, HAND_SIZE);
      judge.swappedThisRound = true;
      this.emitState();
      return { ok: true, swapped: removedCount };
    }

    /**
     * Jogador envia 1, 2 ou 3 cartas brancas na ordem escolhida
     * blankTexts: { [instanceId]: "Texto digitado na hora" }
     */
    submitCards(playerId, orderedInstanceIds, blankTexts = {}) {
      if (this.phase !== 'CHOOSING') return { ok: false, error: 'A fase de escolha já encerrou.' };
      const judge = this.getCurrentJudge();
      if (!this.settings.votingMode && judge && judge.id === playerId) {
        return { ok: false, error: 'Você é o F.D.P. (Juiz) desta rodada!' };
      }

      const player = this.players.find((p) => p.id === playerId && !p.isBot && !p.isSpectator);
      if (!player) return { ok: false, error: 'Jogador não encontrado.' };

      if (this.submissions.some((s) => s.playerId === playerId)) {
        return { ok: false, error: 'Você já enviou sua resposta!' };
      }

      const required = this.currentBlackCard?.pick || 1;
      if (!Array.isArray(orderedInstanceIds) || orderedInstanceIds.length !== required) {
        return { ok: false, error: `Escolha exatamente ${required} carta(s).` };
      }

      const selectedCards = [];
      for (const instId of orderedInstanceIds) {
        const card = player.hand.find((c) => c.instanceId === instId);
        if (!card) return { ok: false, error: 'Carta inválida.' };
        let finalText = card.text;
        if (card.isBlank) {
          const customTxt = String(blankTexts[instId] || '').trim().slice(0, 140);
          if (!customTxt) {
            return { ok: false, error: 'Escreva o texto da sua Carta Coringa!' };
          }
          finalText = customTxt;
        }
        selectedCards.push({
          id: card.id,
          instanceId: card.instanceId,
          text: finalText,
          isBlank: Boolean(card.isBlank)
        });
      }

      // Remove da mão do jogador e manda pro descarte
      const usedSet = new Set(orderedInstanceIds);
      player.hand = player.hand.filter((c) => {
        if (usedSet.has(c.instanceId)) {
          if (!c.isBlank) this.whiteDiscard.push(c);
          return false;
        }
        return true;
      });

      // Toda vez que o jogador usa carta(s), já recebe nova(s) para manter a mão com 6 cartas
      this.replenishPlayerHand(player, HAND_SIZE);

      this.submissions.push({
        subId: uid('sub'),
        playerId: player.id,
        cards: selectedCards,
        revealed: false
      });

      this.checkAllSubmitted();
      this.emitState();
      return { ok: true };
    }

    checkAllSubmitted() {
      if (this.phase !== 'CHOOSING') return;
      const judge = this.getCurrentJudge();
      const requiredHumans = this.settings.votingMode
        ? this.getActiveHumanPlayers()
        : this.getActiveHumanPlayers().filter((p) => p.id !== judge?.id);
      const submittedHumanCount = requiredHumans.filter((p) =>
        this.submissions.some((s) => s.playerId === p.id)
      ).length;

      if (requiredHumans.length > 0 && submittedHumanCount >= requiredHumans.length) {
        this.enterJudgingPhase();
      }
    }

    forceStartJudging(requesterId) {
      if (this.phase !== 'CHOOSING') return { ok: false };
      const judge = this.getCurrentJudge();
      const requester = this.players.find((p) => p.id === requesterId);
      if (!requester || (!requester.isHost && requester.id !== judge?.id)) {
        return { ok: false, error: 'Apenas o Host ou o F.D.P. da vez pode avançar.' };
      }
      if (this.submissions.length === 0) {
        return { ok: false, error: 'Ninguém enviou carta ainda!' };
      }
      this.enterJudgingPhase();
      this.emitState();
      return { ok: true };
    }

    enterJudgingPhase() {
      this.clearRoundTimer();
      // Embaralha todas as respostas para garantir anonimato total!
      this.submissions = shuffleArray(this.submissions);
      this.votes = {};
      // No modo votação, já revela todas as cartas automaticamente para todos votarem!
      if (this.settings.votingMode) {
        this.submissions.forEach((s) => {
          s.revealed = true;
        });
      }
      this.phase = 'JUDGING';
    }

    castVote(playerId, subId) {
      if (this.phase !== 'JUDGING' || !this.settings.votingMode) {
        return { ok: false, error: 'A votação não está ativa agora.' };
      }
      const voter = this.players.find((p) => p.id === playerId && !p.isBot && !p.isSpectator);
      if (!voter) return { ok: false, error: 'Jogador inválido.' };

      const targetSub = this.submissions.find((s) => s.subId === subId);
      if (!targetSub) return { ok: false, error: 'Resposta não encontrada.' };
      if (targetSub.playerId === playerId) {
        return { ok: false, error: 'Você não pode votar na sua própria carta!' };
      }

      this.votes[playerId] = subId;

      const humans = this.getActiveHumanPlayers();
      const totalVotes = Object.keys(this.votes).length;
      if (totalVotes >= humans.length) {
        return this.finishVoting();
      }

      this.emitState();
      return { ok: true };
    }

    finishVoting(requesterId = null) {
      if (this.phase !== 'JUDGING' || !this.settings.votingMode) {
        return { ok: false };
      }
      if (requesterId) {
        const req = this.players.find((p) => p.id === requesterId);
        if (!req || !req.isHost) {
          return { ok: false, error: 'Apenas o criador da sala pode encerrar a votação.' };
        }
      }

      const voteCounts = {};
      for (const s of this.submissions) voteCounts[s.subId] = 0;
      for (const votedSubId of Object.values(this.votes)) {
        if (voteCounts[votedSubId] !== undefined) voteCounts[votedSubId] += 1;
      }

      let maxVotes = -1;
      let tiedSubs = [];
      for (const s of this.submissions) {
        const count = voteCounts[s.subId] || 0;
        if (count > maxVotes) {
          maxVotes = count;
          tiedSubs = [s];
        } else if (count === maxVotes) {
          tiedSubs.push(s);
        }
      }

      const winningSub = tiedSubs[Math.floor(Math.random() * tiedSubs.length)] || this.submissions[0];
      if (!winningSub) return { ok: false, error: 'Nenhuma resposta para premiar.' };

      const winner = this.players.find((p) => p.id === winningSub.playerId);
      if (winner) winner.score += 1;

      this.lastWinner = {
        subId: winningSub.subId,
        playerId: winner?.id || winningSub.playerId,
        playerName: winner?.name || 'Desconhecido',
        playerAvatar: winner?.avatar || '😈',
        isBot: Boolean(winner?.isBot),
        cards: winningSub.cards,
        blackCard: this.currentBlackCard,
        roundNumber: this.roundNumber,
        votesCount: Math.max(0, maxVotes)
      };

      this.hallOfShame.push(this.lastWinner);

      for (const p of this.getActiveHumanPlayers()) {
        this.replenishPlayerHand(p, HAND_SIZE);
      }

      const target = this.settings.targetScore;
      this.phase = target > 0 && winner && winner.score >= target ? 'GAME_OVER' : 'ROUND_RESULT';
      this.emitState();
      return { ok: true };
    }

    revealSubmission(judgeId, subId) {
      if (this.phase !== 'JUDGING') return { ok: false };
      const judge = this.getCurrentJudge();
      if (!judge || judge.id !== judgeId) {
        return { ok: false, error: 'Só o F.D.P. da rodada pode virar as cartas!' };
      }
      const sub = this.submissions.find((s) => s.subId === subId);
      if (!sub) return { ok: false };
      sub.revealed = true;
      this.emitState();
      return { ok: true };
    }

    pickWinner(judgeId, subId) {
      if (this.phase !== 'JUDGING') return { ok: false };
      const judge = this.getCurrentJudge();
      if (!judge || judge.id !== judgeId) {
        return { ok: false, error: 'Só o F.D.P. da rodada escolhe o vencedor!' };
      }

      const allRevealed = this.submissions.every((s) => s.revealed);
      if (!allRevealed) {
        return { ok: false, error: 'Vire todas as respostas na mesa antes de escolher o vencedor!' };
      }

      const winningSub = this.submissions.find((s) => s.subId === subId);
      if (!winningSub) return { ok: false };

      const winner = this.players.find((p) => p.id === winningSub.playerId);
      if (winner) {
        winner.score += 1;
      }

      this.lastWinner = {
        subId: winningSub.subId,
        playerId: winner?.id || winningSub.playerId,
        playerName: winner?.name || 'Desconhecido',
        playerAvatar: winner?.avatar || '😈',
        isBot: Boolean(winner?.isBot),
        cards: winningSub.cards,
        blackCard: this.currentBlackCard,
        roundNumber: this.roundNumber
      };

      this.hallOfShame.push(this.lastWinner);

      // Recompõe as mãos de todos para 10 cartas
      for (const p of this.getActiveHumanPlayers()) {
        this.replenishPlayerHand(p, HAND_SIZE);
      }

      const target = this.settings.targetScore;
      if (target > 0 && winner && winner.score >= target) {
        this.phase = 'GAME_OVER';
      } else {
        this.phase = 'ROUND_RESULT';
      }

      this.emitState();
      return { ok: true };
    }

    triggerReaction(fromPlayerId, subId, emoji) {
      const sender = this.players.find((p) => p.id === fromPlayerId);
      const allowed = [
        'sentiment_very_satisfied',
        'skull',
        'local_fire_department',
        'sick',
        'mood_bad',
        'thumb_up',
        '😂',
        '💀',
        '🔥',
        '🤮',
        '😈',
        '👏'
      ];
      if (!allowed.includes(emoji)) return;
      const reaction = {
        id: uid('rx'),
        subId: subId || null,
        emoji,
        senderName: sender ? sender.name : ''
      };
      this.onReaction(reaction);
    }

    /**
     * Gera o estado público seguro (NÃO vaza as mãos dos outros nem de quem é cada carta durante JUDGING!)
     */
    getPublicState() {
      const judge = this.getCurrentJudge();
      const submittedIds = new Set(this.submissions.map((s) => s.playerId));

      return {
        version: this.stateVersion,
        phase: this.phase,
        roundNumber: this.roundNumber,
        settings: { ...this.settings },
        judgeId: judge ? judge.id : null,
        judgeName: judge ? judge.name : null,
        currentBlackCard: this.currentBlackCard,
        roundDeadline: this.roundDeadline,
        players: this.players.map((p) => ({
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          score: p.score,
          isHost: p.isHost,
          isBot: p.isBot,
          isSpectator: p.isSpectator,
          connected: p.connected,
          hasSubmitted: submittedIds.has(p.id),
          swappedThisRound: p.swappedThisRound,
          handCount: p.hand.length
        })),
        submissionsCount: this.submissions.length,
        submissions:
          this.phase === 'JUDGING' || this.phase === 'ROUND_RESULT' || this.phase === 'GAME_OVER'
            ? this.submissions.map((s, idx) => ({
                subId: s.subId,
                index: idx + 1,
                revealed: s.revealed,
                cards: s.revealed ? s.cards : s.cards.map(() => ({ hidden: true })),
                // Só revela o dono da carta DEPOIS que o vencedor da rodada foi escolhido!
                ownerName:
                  this.phase === 'ROUND_RESULT' || this.phase === 'GAME_OVER'
                    ? this.players.find((p) => p.id === s.playerId)?.name || '?'
                    : null,
                ownerAvatar:
                  this.phase === 'ROUND_RESULT' || this.phase === 'GAME_OVER'
                    ? this.players.find((p) => p.id === s.playerId)?.avatar || '😈'
                    : null,
                isWinner: this.lastWinner?.subId === s.subId,
                voteCount: Object.values(this.votes || {}).filter((v) => v === s.subId).length
              }))
            : [],
        votesCount: Object.keys(this.votes || {}).length,
        votedPlayerIds: Object.keys(this.votes || {}),
        lastWinner: this.lastWinner,
        hallOfShame: this.hallOfShame
      };
    }

    getPrivateStateForPlayer(playerId) {
      const player = this.players.find((p) => p.id === playerId);
      const mySub = this.submissions.find((s) => s.playerId === playerId);
      return {
        playerId,
        hand: player ? player.hand : [],
        mySubmission: mySub ? mySub.cards : null,
        swappedThisRound: player ? player.swappedThisRound : false
      };
    }

    emitState() {
      this.stateVersion = (this.stateVersion || 0) + 1;
      this.onStateChange(this.getPublicState());
    }
  }

  /**
   * Ajusta a primeira letra da carta branca para minúscula quando ela entra no meio
   * de uma frase (exceto nomes próprios/siglas), deixando a leitura coerente.
   */
  function smartCaseForSlot(beforeText, answerText) {
    if (!answerText) return '';
    const trimmedBefore = (beforeText || '').trimEnd();
    const isSentenceStart =
      !trimmedBefore || /[.!?:"“]$/.test(trimmedBefore);
    if (isSentenceStart) return answerText;

    // Preserva siglas e nomes próprios conhecidos
    const firstWord = answerText.split(/\s+/)[0] || '';
    if (/^[A-ZÁÉÍÓÚÂÊÔÃÕÇ]{2,}/.test(firstWord)) return answerText;
    const properNouns = /^(Tinder|OnlyFans|Pix|SUS|ENEM|WhatsApp|Tadala|Corote|Havaianas|Shopee|JBL|Detran|Anvisa|Disney|Fantástico|Brasil|Lucas|Samucka|Ana)/i;
    if (properNouns.test(firstWord)) return answerText;

    // Se começar com letra maiúscula seguida de minúscula, converte só a 1ª letra
    if (/^[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]/.test(answerText)) {
      return answerText.charAt(0).toLowerCase() + answerText.slice(1);
    }
    return answerText;
  }

  /**
   * Utilitário para renderizar a frase da carta preta preenchida com as respostas brancas
   */
  function formatBlackWithWhiteCards(blackText, whiteCards) {
    if (!blackText) return '';
    if (!Array.isArray(whiteCards) || whiteCards.length === 0) return blackText;

    let idx = 0;
    const hasBlanks = /_{3,}/.test(blackText);
    if (hasBlanks) {
      let replaced = blackText.replace(/_{3,}/g, (match, offset) => {
        const card = whiteCards[idx++];
        if (!card) return '________';
        const clean = card.text.replace(/\.$/, '');
        const adjusted = smartCaseForSlot(blackText.slice(0, offset), clean);
        return `[[${adjusted}]]`;
      });
      while (idx < whiteCards.length) {
        replaced += ` [[${whiteCards[idx++].text}]]`;
      }
      return replaced;
    }

    // Caso a carta preta seja uma pergunta direta sem "________"
    const joined = whiteCards.map((c) => `[[${c.text}]]`).join(' + ');
    return `${blackText} ${joined}`;
  }

  global.FDPGameEngine = FDPGameEngine;
  global.formatBlackWithWhiteCards = formatBlackWithWhiteCards;
  global.smartCaseForSlot = smartCaseForSlot;
})(typeof window !== 'undefined' ? window : globalThis);
