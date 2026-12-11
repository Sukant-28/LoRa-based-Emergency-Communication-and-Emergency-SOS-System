/**
 * GOVERNMENT LoRa DISASTER CONTROL STATION
 * Client-Side Web Serial Controller & Emergency Command Center
 * 
 * Target Architecture:
 * - Local Laptop Web Serial API (115200 baud) <-> Government ESP32
 * - Government ESP32 <-> Semtech SX1278 (RA-02) 433 MHz LoRa
 * - Household ESP32 <-> 0.96" I2C OLED Display + Physical SOS Button
 * 
 * Serial Handshake Protocol:
 * - Outgoing: MSG:<message>\n
 * - Incoming Handshake: TX_OK\n confirms LoRa RF transmission
 * - Incoming Household Alert: SOS_RX|<lat>|<lon>|<sats> or SOS / SOS_ALERT / ALERT:SOS
 */

(function () {
  'use strict';

  // State Management
  const state = {
    port: null,
    reader: null,
    writer: null,
    keepReading: false,
    isConnected: false,
    isTransmitting: false,
    selectedBaud: 115200,
    currentPriority: 'ADVISORY',
    pendingTransmission: null, // { id, text, fullCommand, timestamp, timer }
    stats: {
      totalDispatched: 0,
      confirmedOk: 0,
      failedCount: 0
    },
    messageHistory: [],
    audioMuted: false,
    currentTheme: localStorage.getItem('lora_station_theme') || 'white'
  };

  // Web Audio Context & Siren Generator
  let audioCtx = null;
  let sirenOscillator = null;
  let sirenGain = null;
  let sirenInterval = null;
  let isSirenPlaying = false;

  // DOM Elements Cache
  const DOM = {
    // Header & Clocks & Theme
    connectionPulse: document.getElementById('connectionPulse'),
    connectionStatusText: document.getElementById('connectionStatusText'),
    clockUtc: document.getElementById('clockUtc'),
    clockLocal: document.getElementById('clockLocal'),
    browserWarningBanner: document.getElementById('browserWarningBanner'),
    btnTriggerHouseholdSos: document.getElementById('btnTriggerHouseholdSos'),
    btnThemeToggle: document.getElementById('btnThemeToggle'),
    themeToggleIcon: document.getElementById('themeToggleIcon'),
    themeToggleText: document.getElementById('themeToggleText'),
    headerEmblemBtn: document.getElementById('headerEmblemBtn'),

    // Sidebar
    sidebarPortBadge: document.getElementById('sidebarPortBadge'),
    sidebarBaudBadge: document.getElementById('sidebarBaudBadge'),
    navItems: document.querySelectorAll('.sidebar-nav .nav-item'),

    // Stats
    statSerialLink: document.getElementById('statSerialLink'),
    statSerialDetail: document.getElementById('statSerialDetail'),
    statLastAck: document.getElementById('statLastAck'),
    statLastAckDetail: document.getElementById('statLastAckDetail'),
    statAlertLevel: document.getElementById('statAlertLevel'),
    statAlertDetail: document.getElementById('statAlertDetail'),
    statTotalSent: document.getElementById('statTotalSent'),
    statOkCount: document.getElementById('statOkCount'),
    statErrCount: document.getElementById('statErrCount'),

    // Serial Connection Panel
    baudSelect: document.getElementById('baudSelect'),
    btnConnect: document.getElementById('btnConnect'),
    btnDisconnect: document.getElementById('btnDisconnect'),
    portInfo: document.getElementById('portInfo'),
    connPill: document.getElementById('connPill'),
    connPillText: document.getElementById('connPillText'),

    // Message Composer
    priorityRadios: document.querySelectorAll('input[name="priorityLevel"]'),
    templateButtons: document.querySelectorAll('.template-btn'),
    messageInput: document.getElementById('messageInput'),
    charCount: document.getElementById('charCount'),
    charLimit: document.getElementById('charLimit'),
    charProgress: document.getElementById('charProgress'),
    framePreview: document.getElementById('framePreview'),
    btnClearComposer: document.getElementById('btnClearComposer'),
    btnSendEmergency: document.getElementById('btnSendEmergency'),
    sendBtnText: document.getElementById('sendBtnText'),

    // History Table
    historyTable: document.getElementById('historyTable'),
    historyTableBody: document.getElementById('historyTableBody'),
    emptyHistoryRow: document.getElementById('emptyHistoryRow'),
    btnExportCsv: document.getElementById('btnExportCsv'),
    btnClearHistory: document.getElementById('btnClearHistory'),

    // Serial Monitor
    serialConsole: document.getElementById('serialConsole'),
    autoscrollCheck: document.getElementById('autoscrollCheck'),
    btnClearConsole: document.getElementById('btnClearConsole'),
    rawCommandInput: document.getElementById('rawCommandInput'),
    btnSendRaw: document.getElementById('btnSendRaw'),

    // Floating Interactive Emergency Dock
    floatingDock: document.getElementById('floatingDock'),
    dockBtnSos: document.getElementById('dockBtnSos'),
    dockBtnEvac: document.getElementById('dockBtnEvac'),
    dockBtnFlood: document.getElementById('dockBtnFlood'),
    dockBtnCyclone: document.getElementById('dockBtnCyclone'),
    dockBtnGps: document.getElementById('dockBtnGps'),
    dockBtnAudio: document.getElementById('dockBtnAudio'),
    dockAudioIcon: document.getElementById('dockAudioIcon'),
    dockBtnInfo: document.getElementById('dockBtnInfo'),

    // Emergency Popup Red Alert Modal
    sosAlertModal: document.getElementById('sosAlertModal'),
    btnDismissSosModal: document.getElementById('btnDismissSosModal'),
    btnAcknowledgeSos: document.getElementById('btnAcknowledgeSos'),
    btnDispatchEvacOrder: document.getElementById('btnDispatchEvacOrder'),
    sosNodeId: document.getElementById('sosNodeId'),
    sosSector: document.getElementById('sosSector'),
    sosTimestamp: document.getElementById('sosTimestamp'),
    sosSignalRssi: document.getElementById('sosSignalRssi'),
    sosSignalSnr: document.getElementById('sosSignalSnr'),
    sosGpsCoords: document.getElementById('sosGpsCoords'),
    sosGpsFix: document.getElementById('sosGpsFix'),
    sosAlertMessage: document.getElementById('sosAlertMessage'),

    // Interactive Info Popup Dialog
    interactiveInfoPopup: document.getElementById('interactiveInfoPopup'),
    popupCardIcon: document.getElementById('popupCardIcon'),
    popupCardTitle: document.getElementById('popupCardTitle'),
    popupCardBody: document.getElementById('popupCardBody'),
    btnDismissInfoPopup: document.getElementById('btnDismissInfoPopup'),
    btnPopupPrimaryAction: document.getElementById('btnPopupPrimaryAction'),

    // Toast
    toastContainer: document.getElementById('toastContainer')
  };

  // Warning Templates Dictionary
  const WARNING_PRESETS = {
    flood: {
      priority: 'URGENT',
      text: 'FLASH FLOOD: Rising waters reported. Evacuate to elevated shelters immediately.'
    },
    cyclone: {
      priority: 'URGENT',
      text: 'CYCLONE WARNING: Heavy gusts incoming. Stay inside, fasten windows and shutters.'
    },
    fire: {
      priority: 'SOS',
      text: 'WILDFIRE EVAC: Fire spreading fast. Follow East Highway route to safe zone now.'
    },
    evac: {
      priority: 'SOS',
      text: 'MANDATORY EVACUATION: District emergency active. Report to Relief Camp A.'
    },
    safe: {
      priority: 'ADVISORY',
      text: 'ALL CLEAR: Emergency condition normalized. Await local relief team briefing.'
    },
    sos: {
      priority: 'SOS',
      text: 'CRITICAL SOS: Extreme hazard alert. Search & Rescue teams mobilized to sector.'
    }
  };

  /* ==========================================================================
     INITIALIZATION & COMPATIBILITY CHECK
     ========================================================================== */
  function init() {
    applyTheme(state.currentTheme);
    startClocks();
    checkWebSerialSupport();
    attachEventListeners();
    updateComposerPreview();
    updateUiConnectionState(false);
    initGpsDashboard();
  }

  function applyTheme(theme) {
    state.currentTheme = theme;
    localStorage.setItem('lora_station_theme', theme);
    if (theme === 'navy') {
      document.body.className = 'theme-navy';
      if (DOM.themeToggleIcon) DOM.themeToggleIcon.textContent = '🌙';
      if (DOM.themeToggleText) DOM.themeToggleText.textContent = 'Dark Navy';
    } else {
      document.body.className = 'theme-white';
      if (DOM.themeToggleIcon) DOM.themeToggleIcon.textContent = '☀️';
      if (DOM.themeToggleText) DOM.themeToggleText.textContent = 'White Theme';
    }
  }

  function toggleTheme() {
    const nextTheme = state.currentTheme === 'white' ? 'navy' : 'white';
    applyTheme(nextTheme);
    showToast(`Switched to ${nextTheme === 'white' ? 'White' : 'Dark Navy'} theme`, 'info');
  }

  function checkWebSerialSupport() {
    const isSupported = 'serial' in navigator;
    if (!isSupported) {
      if (DOM.browserWarningBanner) {
        DOM.browserWarningBanner.classList.remove('hidden');
      }
      if (DOM.btnConnect) {
        DOM.btnConnect.disabled = true;
      }
      logConsole('ERROR: Web Serial API is NOT supported in this browser. Please use Chrome, Edge, or Opera on localhost/HTTPS.', 'error-line');
      showToast('Web Serial API not supported in this browser', 'danger');
    } else {
      logConsole('Web Serial API verified: Ready for ESP32 connection at 115200 baud.', 'system-line');
      // Listen for unexpected USB unplug event
      navigator.serial.addEventListener('disconnect', (event) => {
        logConsole('SYSTEM: Hardware device unplugged/disconnected from USB port.', 'error-line');
        showToast('ESP32 USB cable was unplugged', 'warning');
        handleDisconnection();
      });
    }
  }

  /* ==========================================================================
     CLOCKS (UTC & LOCAL)
     ========================================================================== */
  function startClocks() {
    function tick() {
      const now = new Date();
      if (DOM.clockUtc) {
        DOM.clockUtc.textContent = `UTC: ${now.toUTCString().slice(17, 25)}`;
      }
      if (DOM.clockLocal) {
        DOM.clockLocal.textContent = `LOCAL: ${now.toLocaleTimeString()}`;
      }
    }
    tick();
    setInterval(tick, 1000);
  }

  /* ==========================================================================
     WEB AUDIO API: SYNTHESIZED EMERGENCY SIREN
     ========================================================================== */
  function initAudioContext() {
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
      }
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
  }

  function startEmergencySiren() {
    if (state.audioMuted) return;
    try {
      initAudioContext();
      if (!audioCtx) return;

      if (isSirenPlaying) return;
      isSirenPlaying = true;

      // Create oscillator and gain node
      sirenOscillator = audioCtx.createOscillator();
      sirenGain = audioCtx.createGain();

      sirenOscillator.type = 'sawtooth';
      sirenOscillator.frequency.setValueAtTime(880, audioCtx.currentTime);

      sirenGain.gain.setValueAtTime(0.08, audioCtx.currentTime);

      sirenOscillator.connect(sirenGain);
      sirenGain.connect(audioCtx.destination);

      sirenOscillator.start();

      // Alternate frequencies between 880Hz and 660Hz every 400ms (Emergency Two-Tone Siren)
      let highTone = true;
      sirenInterval = setInterval(() => {
        if (!audioCtx || !sirenOscillator || !isSirenPlaying) return;
        const targetFreq = highTone ? 660 : 880;
        sirenOscillator.frequency.setTargetAtTime(targetFreq, audioCtx.currentTime, 0.08);
        highTone = !highTone;
      }, 400);

    } catch (e) {
      console.warn('Audio siren start failed:', e);
    }
  }

  function stopEmergencySiren() {
    if (!isSirenPlaying) return;
    isSirenPlaying = false;

    if (sirenInterval) {
      clearInterval(sirenInterval);
      sirenInterval = null;
    }

    if (sirenOscillator) {
      try {
        sirenOscillator.stop();
        sirenOscillator.disconnect();
      } catch (e) {}
      sirenOscillator = null;
    }

    if (sirenGain) {
      try {
        sirenGain.disconnect();
      } catch (e) {}
      sirenGain = null;
    }
  }

  function toggleSirenAudio() {
    state.audioMuted = !state.audioMuted;
    if (state.audioMuted) {
      stopEmergencySiren();
      if (DOM.dockAudioIcon) DOM.dockAudioIcon.textContent = '🔇';
      showToast('Emergency Siren Audio Muted', 'info');
    } else {
      if (DOM.dockAudioIcon) DOM.dockAudioIcon.textContent = '🔊';
      showToast('Emergency Siren Audio Enabled', 'info');
      // Play brief test beep
      try {
        initAudioContext();
        if (audioCtx) {
          const osc = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(880, audioCtx.currentTime);
          g.gain.setValueAtTime(0.05, audioCtx.currentTime);
          osc.connect(g);
          g.connect(audioCtx.destination);
          osc.start();
          osc.stop(audioCtx.currentTime + 0.15);
        }
      } catch (e) {}
    }
  }

  /* ==========================================================================
     EMERGENCY RED ALERT POPUP (HOUSEHOLD SOS HANDSHAKE)
     ========================================================================== */
  function triggerHouseholdSosAlert(data = {}) {
    const nowTime = new Date().toLocaleTimeString();
    const nodeId = data.nodeId || 'HOUSEHOLD NODE #01';
    const sector = data.sector || 'Sector 4 - Lowland Community';
    const coords = data.gps ? `${data.gps.latitude.toFixed(6)}° N, ${data.gps.longitude.toFixed(6)}° E` : '22.243812° N, 84.817800° E';
    const sats = data.gps ? `${data.gps.satellites} Satellites Locked` : '3 Satellites (Simulated Fix)';
    const message = data.message || 'Resident pressed physical SOS button on Household ESP32! Immediate emergency response required.';

    // Populate Modal Details
    if (DOM.sosNodeId) DOM.sosNodeId.textContent = nodeId;
    if (DOM.sosSector) DOM.sosSector.textContent = sector;
    if (DOM.sosTimestamp) DOM.sosTimestamp.textContent = nowTime;
    if (DOM.sosGpsCoords) DOM.sosGpsCoords.textContent = coords;
    if (DOM.sosGpsFix) DOM.sosGpsFix.textContent = sats;
    if (DOM.sosAlertMessage) DOM.sosAlertMessage.innerHTML = `<strong>CRITICAL DISTRESS SIGNAL:</strong> ${escapeHtml(message)}`;

    // Show Red Alert Modal
    if (DOM.sosAlertModal) {
      DOM.sosAlertModal.classList.remove('hidden');
    }

    // Play Siren
    startEmergencySiren();

    // Elevate Alert Status on Overview Card
    DOM.statAlertLevel.textContent = 'CRITICAL SOS';
    DOM.statAlertLevel.style.color = 'var(--accent-red)';
    DOM.statAlertDetail.textContent = `INCOMING HOUSEHOLD ALERT AT ${nowTime}`;

    // Record Event in History Log
    const historyItem = {
      id: 'SOS-' + Date.now().toString().slice(-6),
      time: nowTime,
      priority: 'SOS',
      message: `[INCOMING SOS] Alert triggered by ${nodeId} (${sector})`,
      serialFrame: `INCOMING_RF: 433.00MHz`,
      status: 'CONFIRMED',
      details: 'Household SOS Button Triggered'
    };
    state.messageHistory.unshift(historyItem);
    renderHistoryTable();

    logConsole(`🚨 EMERGENCY RED ALERT: Received Household SOS from ${nodeId} [${coords}]`, 'error-line');
    showToast('🚨 EMERGENCY RED ALERT: Household SOS Received!', 'danger');
  }

  function dismissSosModal() {
    stopEmergencySiren();
    if (DOM.sosAlertModal) {
      DOM.sosAlertModal.classList.add('hidden');
    }
  }

  /* ==========================================================================
     INTERACTIVE POPUP DIALOGS (CLICKABLE ICONS)
     ========================================================================== */
  const INTERACTIVE_POPUP_DATA = {
    emblem: {
      icon: '🛡️',
      title: 'NDMA Base Station Telemetry',
      body: `
        <p><strong>Station ID:</strong> NDMA-LORA-BASE-01</p>
        <p><strong>Authority:</strong> National Disaster Management Division</p>
        <p><strong>Carrier:</strong> 433.00 MHz Semtech SX1278 (RA-02) SPI Transceiver</p>
        <p><strong>Spreading Factor:</strong> SF9 | <strong>Bandwidth:</strong> 125 kHz | <strong>Coding Rate:</strong> 4/5</p>
        <p><strong>Topology:</strong> One-to-Many Emergency Broadcast + Household Uplink</p>
      `
    },
    serial: {
      icon: '🔌',
      title: 'USB Serial Interface Diagnostics',
      body: `
        <p><strong>API:</strong> Web Serial API (W3C Standard)</p>
        <p><strong>Configured Baud Rate:</strong> 115200 bps</p>
        <p><strong>Framing:</strong> 8 Data Bits, 1 Stop Bit, No Parity</p>
        <p><strong>Transmission Line Format:</strong> <code>MSG:&lt;text&gt;\\n</code></p>
        <p><strong>Handshake:</strong> Strictly awaits <code>TX_OK\\n</code> before confirming delivery.</p>
      `
    },
    handshake: {
      icon: '🤝',
      title: 'TX_OK Confirmation Handshake Protocol',
      body: `
        <p>When you click <em>Transmit LoRa Broadcast</em>, the dashboard dispatches <code>MSG:...</code> to the local ESP32.</p>
        <p>The message remains in <strong>PENDING</strong> status until the ESP32 transmits the payload through the SX1278 antenna and returns <code>TX_OK\\n</code> over serial.</p>
        <p>If no <code>TX_OK</code> returns within 8 seconds, the status transitions to <strong>TIMEOUT</strong>.</p>
      `
    },
    alertLevel: {
      icon: '⚠️',
      title: 'Disaster Emergency Escalation',
      body: `
        <p><strong>Level 1 (Advisory):</strong> Routine updates, stand-down notices, and weather advisories.</p>
        <p><strong>Level 2 (Urgent):</strong> Flood and cyclone active warnings.</p>
        <p><strong>Level 3 (Critical SOS):</strong> Immediate evacuation and rescue operations.</p>
        <p>Physical household buttons trigger Level 3 Critical SOS immediately.</p>
      `
    },
    stats: {
      icon: '📊',
      title: 'Session Transmission Metrics',
      body: `
        <p>Real-time accounting of packets dispatched during this operator session.</p>
        <p>Dispatched records can be exported directly to a standard <strong>CSV file</strong> for disaster authority audit compliance.</p>
      `
    },
    hardware: {
      icon: '📡',
      title: 'Transmitter & Receiver Specs',
      body: `
        <p><strong>Base Controller:</strong> ESP32 DevKit V1 (30-pin, CP2102/CH340)</p>
        <p><strong>Transceiver:</strong> Semtech SX1278 (RA-02) 433 MHz SPI Module</p>
        <p><strong>Household Receiver:</strong> ESP32 + 0.96" SSD1306 OLED + 5V Piezo Buzzer</p>
        <p><strong>Autonomous:</strong> 100% off-grid operation without internet or cellular connectivity.</p>
      `
    }
  };

  function showInteractiveInfoPopup(type) {
    const data = INTERACTIVE_POPUP_DATA[type];
    if (!data) return;

    if (DOM.popupCardIcon) DOM.popupCardIcon.textContent = data.icon;
    if (DOM.popupCardTitle) DOM.popupCardTitle.textContent = data.title;
    if (DOM.popupCardBody) DOM.popupCardBody.innerHTML = data.body;

    if (DOM.interactiveInfoPopup) {
      DOM.interactiveInfoPopup.classList.remove('hidden');
    }
  }

  function dismissInfoPopup() {
    if (DOM.interactiveInfoPopup) {
      DOM.interactiveInfoPopup.classList.add('hidden');
    }
  }

  /* ==========================================================================
     EVENT LISTENERS SETUP
     ========================================================================== */
  function attachEventListeners() {
    // Theme toggle
    if (DOM.btnThemeToggle) {
      DOM.btnThemeToggle.addEventListener('click', toggleTheme);
    }

    // Manual test button for household SOS
    if (DOM.btnTriggerHouseholdSos) {
      DOM.btnTriggerHouseholdSos.addEventListener('click', () => {
        triggerHouseholdSosAlert({
          nodeId: 'HOUSEHOLD NODE #01',
          sector: 'Sector 4 - Lowland Community',
          gps: DEMO_GPS_LOCATION,
          message: 'SIMULATED SOS: Resident pressed physical emergency button on remote ESP32 unit!'
        });
      });
    }

    // Header emblem click
    if (DOM.headerEmblemBtn) {
      DOM.headerEmblemBtn.addEventListener('click', () => showInteractiveInfoPopup('emblem'));
    }

    // Navigation highlight
    DOM.navItems.forEach(item => {
      item.addEventListener('click', () => {
        DOM.navItems.forEach(i => i.classList.remove('active'));
        item.classList.add('active');
      });
    });

    // Baud selector
    DOM.baudSelect.addEventListener('change', (e) => {
      state.selectedBaud = parseInt(e.target.value, 10);
      DOM.sidebarBaudBadge.textContent = `${state.selectedBaud} BPS`;
      logConsole(`Baud rate configured to ${state.selectedBaud} bps.`, 'system-line');
    });

    // Connect & Disconnect buttons
    DOM.btnConnect.addEventListener('click', connectSerialPort);
    DOM.btnDisconnect.addEventListener('click', disconnectSerialPort);

    // Composer Input & Counter
    DOM.messageInput.addEventListener('input', updateComposerPreview);

    // Priority Selection Radios
    DOM.priorityRadios.forEach(radio => {
      radio.addEventListener('change', (e) => {
        state.currentPriority = e.target.value;
        updateAlertLevelStat();
        updateComposerPreview();
      });
    });

    // Warning Templates
    DOM.templateButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const presetKey = btn.getAttribute('data-preset');
        applyPreset(presetKey);
      });
    });

    // Composer Clear
    DOM.btnClearComposer.addEventListener('click', () => {
      DOM.messageInput.value = '';
      updateComposerPreview();
      DOM.messageInput.focus();
    });

    // Send Broadcast
    DOM.btnSendEmergency.addEventListener('click', transmitBroadcast);

    // Serial Monitor controls
    DOM.btnClearConsole.addEventListener('click', () => {
      DOM.serialConsole.innerHTML = '';
      logConsole('Console cleared by operator.', 'system-line');
    });

    // Raw serial command send
    DOM.btnSendRaw.addEventListener('click', sendRawSerialCommand);
    DOM.rawCommandInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        sendRawSerialCommand();
      }
    });

    // History Table actions
    DOM.btnClearHistory.addEventListener('click', clearHistory);
    DOM.btnExportCsv.addEventListener('click', exportHistoryCsv);

    // Interactive Stat Icons Click
    document.querySelectorAll('.interactive-icon-btn, .interactive-panel-card').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const type = btn.getAttribute('data-interactive');
        if (type) {
          showInteractiveInfoPopup(type);
        }
      });
    });

    // Floating Dock Icons Actions
    if (DOM.dockBtnSos) {
      DOM.dockBtnSos.addEventListener('click', () => {
        triggerHouseholdSosAlert({
          nodeId: 'HOUSEHOLD NODE #01',
          sector: 'Sector 4 - Lowland Community',
          gps: DEMO_GPS_LOCATION,
          message: 'CRITICAL EMERGENCY: Resident activated physical SOS button on remote ESP32 unit!'
        });
      });
    }

    if (DOM.dockBtnEvac) {
      DOM.dockBtnEvac.addEventListener('click', () => {
        applyPreset('evac');
        const broadcastSection = document.getElementById('broadcast-section');
        if (broadcastSection) broadcastSection.scrollIntoView({ behavior: 'smooth' });
      });
    }

    if (DOM.dockBtnFlood) {
      DOM.dockBtnFlood.addEventListener('click', () => {
        applyPreset('flood');
        const broadcastSection = document.getElementById('broadcast-section');
        if (broadcastSection) broadcastSection.scrollIntoView({ behavior: 'smooth' });
      });
    }

    if (DOM.dockBtnCyclone) {
      DOM.dockBtnCyclone.addEventListener('click', () => {
        applyPreset('cyclone');
        const broadcastSection = document.getElementById('broadcast-section');
        if (broadcastSection) broadcastSection.scrollIntoView({ behavior: 'smooth' });
      });
    }

    if (DOM.dockBtnGps) {
      DOM.dockBtnGps.addEventListener('click', () => {
        activateGpsDemoMode();
        const gpsSection = document.getElementById('gps-section');
        if (gpsSection) gpsSection.scrollIntoView({ behavior: 'smooth' });
      });
    }

    if (DOM.dockBtnAudio) {
      DOM.dockBtnAudio.addEventListener('click', toggleSirenAudio);
    }

    if (DOM.dockBtnInfo) {
      DOM.dockBtnInfo.addEventListener('click', () => showInteractiveInfoPopup('hardware'));
    }

    // Emergency Modal Dismiss / Acknowledge Buttons
    if (DOM.btnDismissSosModal) {
      DOM.btnDismissSosModal.addEventListener('click', dismissSosModal);
    }

    if (DOM.btnAcknowledgeSos) {
      DOM.btnAcknowledgeSos.addEventListener('click', () => {
        dismissSosModal();
        logConsole('SYSTEM: Operator acknowledged Household SOS alarm. Siren silenced.', 'system-line');
        showToast('Household SOS Acknowledged • Siren Silenced', 'success');
      });
    }

    if (DOM.btnDispatchEvacOrder) {
      DOM.btnDispatchEvacOrder.addEventListener('click', () => {
        dismissSosModal();
        // Pre-populate evacuation warning
        DOM.messageInput.value = 'MANDATORY EVACUATION: Household SOS confirmed in Sector 4. Search and rescue teams deployed. Evacuate immediately!';
        state.currentPriority = 'SOS';
        DOM.priorityRadios.forEach(r => r.checked = (r.value === 'SOS'));
        updateAlertLevelStat();
        updateComposerPreview();

        const broadcastSection = document.getElementById('broadcast-section');
        if (broadcastSection) broadcastSection.scrollIntoView({ behavior: 'smooth' });
        DOM.messageInput.focus();
        showToast('Evacuation dispatch loaded into composer!', 'danger');
      });
    }

    // Interactive Info Popup Dismiss
    if (DOM.btnDismissInfoPopup) {
      DOM.btnDismissInfoPopup.addEventListener('click', dismissInfoPopup);
    }
    if (DOM.btnPopupPrimaryAction) {
      DOM.btnPopupPrimaryAction.addEventListener('click', dismissInfoPopup);
    }
    if (DOM.interactiveInfoPopup) {
      DOM.interactiveInfoPopup.addEventListener('click', (e) => {
        if (e.target === DOM.interactiveInfoPopup) {
          dismissInfoPopup();
        }
      });
    }
  }

  /* ==========================================================================
     WEB SERIAL COMMUNICATION ENGINE
     ========================================================================== */
  async function connectSerialPort() {
    if (!('serial' in navigator)) {
      showToast('Web Serial API not available', 'danger');
      return;
    }

    try {
      logConsole('Requesting user permission for USB Serial Port...', 'system-line');
      state.port = await navigator.serial.requestPort();

      const portInfo = state.port.getInfo();
      const usbVendor = portInfo.usbVendorId ? `0x${portInfo.usbVendorId.toString(16).padStart(4, '0')}` : 'Standard';
      const usbProduct = portInfo.usbProductId ? `0x${portInfo.usbProductId.toString(16).padStart(4, '0')}` : 'UART';

      logConsole(`Opening port at ${state.selectedBaud} baud (Vendor: ${usbVendor}, Product: ${usbProduct})...`, 'system-line');
      await state.port.open({ baudRate: state.selectedBaud });

      state.isConnected = true;
      state.keepReading = true;

      // Update UI
      DOM.portInfo.innerHTML = `COM / USB Port: <strong>VID:${usbVendor} PID:${usbProduct}</strong>`;
      DOM.sidebarPortBadge.textContent = `ESP32 (${usbProduct})`;
      updateUiConnectionState(true);

      showToast('ESP32 Transceiver Connected', 'success');
      logConsole('Serial connection established successfully.', 'system-line');

      // Start asynchronous read loop
      readSerialLoop();
    } catch (err) {
      console.error('Serial connection error:', err);
      logConsole(`PORT ERROR: ${err.message || err}`, 'error-line');

      if (err.name === 'NotFoundError') {
        showToast('No port was selected by operator', 'warning');
      } else if (err.name === 'SecurityError') {
        showToast('Access to serial port denied (Permission issue)', 'danger');
      } else if (err.name === 'NetworkError' || (err.message && err.message.includes('busy'))) {
        showToast('Port already in use! Close Arduino IDE Serial Monitor', 'danger');
      } else {
        showToast(`Failed to open serial port: ${err.message}`, 'danger');
      }

      await handleDisconnection();
    }
  }

  async function disconnectSerialPort() {
    logConsole('Disconnecting serial port requested by operator...', 'system-line');
    await handleDisconnection();
    showToast('ESP32 Disconnected', 'info');
  }

  async function handleDisconnection() {
    state.keepReading = false;

    if (state.reader) {
      try {
        await state.reader.cancel();
      } catch (e) {}
      try {
        state.reader.releaseLock();
      } catch (e) {}
      state.reader = null;
    }

    if (state.writer) {
      try {
        state.writer.releaseLock();
      } catch (e) {}
      state.writer = null;
    }

    if (state.port) {
      try {
        await state.port.close();
      } catch (e) {}
      state.port = null;
    }

    state.isConnected = false;
    state.isTransmitting = false;

    if (state.pendingTransmission && state.pendingTransmission.timer) {
      clearTimeout(state.pendingTransmission.timer);
      markPendingTransmission('TIMEOUT', 'Port disconnected before TX_OK');
    }

    DOM.portInfo.innerHTML = 'COM / USB Port: <strong>Not Selected</strong>';
    DOM.sidebarPortBadge.textContent = 'PORT: NONE';
    updateUiConnectionState(false);
    logConsole('Serial port closed. Transceiver is now offline.', 'system-line');
  }

  /**
   * Continuous Line-based Stream Reader
   */
  async function readSerialLoop() {
    const textDecoder = new TextDecoderStream();
    const readableStreamClosed = state.port.readable.pipeTo(textDecoder.writable);
    const streamReader = textDecoder.readable.getReader();
    state.reader = streamReader;

    let lineBuffer = '';

    try {
      while (state.keepReading) {
        const { value, done } = await streamReader.read();
        if (done) break;

        if (value) {
          lineBuffer += value;
          const lines = lineBuffer.split(/\r?\n/);
          lineBuffer = lines.pop();

          for (const line of lines) {
            const cleanLine = line.trim();
            if (cleanLine.length > 0) {
              handleIncomingSerialLine(cleanLine);
            }
          }
        }
      }
    } catch (err) {
      if (state.keepReading) {
        console.error('Serial read loop error:', err);
        logConsole(`SERIAL RX ERROR: ${err.message}`, 'error-line');
      }
    } finally {
      try {
        streamReader.releaseLock();
      } catch (e) {}
      await readableStreamClosed.catch(() => {});
    }
  }

  /**
   * Parse incoming lines from ESP32
   */
  function handleIncomingSerialLine(rawLine) {
    // 1. Check for Household SOS Alert
    const isIncomingSos = (
      rawLine.startsWith('SOS_RX') || 
      rawLine.startsWith('SOS') || 
      rawLine.startsWith('ALERT:SOS') || 
      rawLine.includes('SOS_ALERT') || 
      rawLine.includes('HOUSEHOLD_SOS') || 
      rawLine.includes('INCOMING_SOS')
    );

    if (isIncomingSos) {
      logConsole(`RX [EMERGENCY SOS] <- ${rawLine}`, 'error-line');
      handleGpsSerialLine(rawLine);
      triggerHouseholdSosAlert({
        nodeId: 'HOUSEHOLD NODE #01',
        sector: 'Sector 4 - Lowland Community',
        message: `Emergency SOS signal received from household unit: ${rawLine}`
      });
      return;
    }

    // 2. Normal GPS parsing
    handleGpsSerialLine(rawLine);

    // 3. LoRa TX Confirmation Handshake
    const isTxOk = (rawLine === 'TX_OK' || rawLine.includes('TX_OK'));
    const isTxErr = (rawLine.includes('TX_ERR') || rawLine.includes('ERROR'));

    if (isTxOk) {
      logConsole(`RX <- ${rawLine}`, 'rx-line txok');
      handleTxOkReceived();
    } else if (isTxErr) {
      logConsole(`RX <- ${rawLine}`, 'error-line');
      handleTxErrorReceived(rawLine);
    } else {
      logConsole(`RX <- ${rawLine}`, 'rx-line');
    }
  }

  /**
   * Send a string to the ESP32 via Serial
   */
  async function writeSerial(text) {
    if (!state.isConnected || !state.port || !state.port.writable) {
      throw new Error('Serial port is not writable. Connect the ESP32 first.');
    }

    const encoder = new TextEncoder();
    const data = encoder.encode(text);

    const writer = state.port.writable.getWriter();
    try {
      await writer.write(data);
    } finally {
      writer.releaseLock();
    }
  }

  /* ==========================================================================
     TRANSMISSION & HANDSHAKE WORKFLOW
     ========================================================================== */
  async function transmitBroadcast() {
    if (!state.isConnected) {
      showToast('Cannot transmit: ESP32 is disconnected', 'warning');
      return;
    }

    if (state.isTransmitting) {
      showToast('Transmission in progress. Please wait for TX_OK.', 'warning');
      return;
    }

    const messageContent = DOM.messageInput.value.trim();
    if (!messageContent) {
      showToast('Please enter a message before transmitting', 'warning');
      DOM.messageInput.focus();
      return;
    }

    let formattedText = messageContent;
    if (state.currentPriority === 'SOS' && !formattedText.toUpperCase().startsWith('SOS')) {
      formattedText = `[SOS] ${formattedText}`;
    } else if (state.currentPriority === 'URGENT' && !formattedText.toUpperCase().startsWith('URGENT') && !formattedText.startsWith('[')) {
      formattedText = `[URGENT] ${formattedText}`;
    }

    const serialPayload = `MSG:${formattedText}\n`;
    const messageId = 'TX-' + Date.now().toString().slice(-6);
    const nowTime = new Date().toLocaleTimeString();

    // Create History Record
    const historyItem = {
      id: messageId,
      time: nowTime,
      priority: state.currentPriority,
      message: formattedText,
      serialFrame: `MSG:${formattedText}`,
      status: 'PENDING',
      details: 'Awaiting TX_OK from ESP32'
    };

    state.messageHistory.unshift(historyItem);
    renderHistoryTable();

    state.isTransmitting = true;
    updateTxUiState(true);

    logConsole(`TX -> MSG:${formattedText}`, 'tx-line');

    try {
      await writeSerial(serialPayload);

      // Start timeout timer (8 seconds)
      const timeoutTimer = setTimeout(() => {
        if (state.pendingTransmission && state.pendingTransmission.id === messageId) {
          logConsole(`WARNING: TX Timeout for ${messageId}. No TX_OK response from ESP32 within 8 seconds.`, 'error-line');
          markPendingTransmission('TIMEOUT', 'No TX_OK response from ESP32 within 8s');
          showToast('Transmission Timeout: No TX_OK from ESP32', 'danger');
        }
      }, 8000);

      state.pendingTransmission = {
        id: messageId,
        text: formattedText,
        fullCommand: serialPayload,
        startTime: performance.now(),
        timer: timeoutTimer
      };

      DOM.statLastAck.textContent = 'TRANSMITTING...';
      DOM.statLastAckDetail.textContent = `Dispatched ${nowTime} • Awaiting TX_OK`;

    } catch (err) {
      console.error('Transmit error:', err);
      logConsole(`TX FAILED: ${err.message}`, 'error-line');
      markPendingTransmission('FAILED', err.message);
      showToast(`Transmission failed: ${err.message}`, 'danger');
    }
  }

  function handleTxOkReceived() {
    if (!state.pendingTransmission) {
      logConsole('Received unsolicited TX_OK from ESP32.', 'system-line');
      return;
    }

    const elapsed = Math.round(performance.now() - state.pendingTransmission.startTime);
    clearTimeout(state.pendingTransmission.timer);

    markPendingTransmission('CONFIRMED', `TX_OK confirmed in ${elapsed}ms`);
    showToast(`Transmission Confirmed! (TX_OK in ${elapsed}ms)`, 'success');

    DOM.statLastAck.textContent = 'CONFIRMED (TX_OK)';
    DOM.statLastAck.style.color = 'var(--accent-emerald)';
    DOM.statLastAckDetail.textContent = `RF Packet Delivered to Air at ${new Date().toLocaleTimeString()} (${elapsed}ms)`;
  }

  function handleTxErrorReceived(errMsg) {
    if (!state.pendingTransmission) return;
    clearTimeout(state.pendingTransmission.timer);

    markPendingTransmission('FAILED', `ESP32 returned error: ${errMsg}`);
    showToast('Transceiver error reported by ESP32', 'danger');

    DOM.statLastAck.textContent = 'FAILED';
    DOM.statLastAck.style.color = 'var(--accent-red)';
    DOM.statLastAckDetail.textContent = errMsg;
  }

  function markPendingTransmission(status, details) {
    if (!state.pendingTransmission) return;

    const targetId = state.pendingTransmission.id;
    const item = state.messageHistory.find(i => i.id === targetId);
    if (item) {
      item.status = status;
      item.details = details;
    }

    state.stats.totalDispatched++;
    if (status === 'CONFIRMED') {
      state.stats.confirmedOk++;
    } else {
      state.stats.failedCount++;
    }

    state.isTransmitting = false;
    state.pendingTransmission = null;

    updateStatsDisplay();
    updateTxUiState(false);
    renderHistoryTable();
  }

  function sendRawSerialCommand() {
    if (!state.isConnected) {
      showToast('Connect ESP32 first to send serial commands', 'warning');
      return;
    }

    const raw = DOM.rawCommandInput.value.trim();
    if (!raw) return;

    logConsole(`TX [RAW] -> ${raw}`, 'tx-line');
    writeSerial(raw + '\n').catch(err => {
      logConsole(`RAW TX ERROR: ${err.message}`, 'error-line');
    });

    DOM.rawCommandInput.value = '';
  }

  /* ==========================================================================
     COMPOSER & TEMPLATES LOGIC
     ========================================================================== */
  function applyPreset(presetKey) {
    const preset = WARNING_PRESETS[presetKey];
    if (!preset) return;

    state.currentPriority = preset.priority;
    DOM.priorityRadios.forEach(radio => {
      radio.checked = (radio.value === preset.priority);
    });

    DOM.messageInput.value = preset.text;
    updateAlertLevelStat();
    updateComposerPreview();
    DOM.messageInput.focus();

    showToast(`Preset Loaded: ${preset.priority}`, 'info');
  }

  function updateComposerPreview() {
    const val = DOM.messageInput.value;
    const len = val.length;
    DOM.charCount.textContent = len;

    const pct = Math.min(100, Math.round((len / 120) * 100));
    DOM.charProgress.style.width = `${pct}%`;

    if (pct > 90) {
      DOM.charProgress.className = 'char-progress-fill danger';
    } else if (pct > 75) {
      DOM.charProgress.className = 'char-progress-fill warn';
    } else {
      DOM.charProgress.className = 'char-progress-fill';
    }

    let prefix = '';
    if (state.currentPriority === 'SOS' && !val.toUpperCase().startsWith('SOS')) {
      prefix = '[SOS] ';
    } else if (state.currentPriority === 'URGENT' && !val.toUpperCase().startsWith('URGENT') && !val.startsWith('[')) {
      prefix = '[URGENT] ';
    }

    const finalPreview = `MSG:${prefix}${val}`;
    DOM.framePreview.textContent = finalPreview;
  }

  function updateAlertLevelStat() {
    if (state.currentPriority === 'SOS') {
      DOM.statAlertLevel.textContent = 'CRITICAL SOS';
      DOM.statAlertLevel.style.color = 'var(--accent-red)';
      DOM.statAlertDetail.textContent = 'Extreme Peril • High-Priority Alert Broadcast';
    } else if (state.currentPriority === 'URGENT') {
      DOM.statAlertLevel.textContent = 'URGENT';
      DOM.statAlertLevel.style.color = 'var(--accent-amber)';
      DOM.statAlertDetail.textContent = 'Disaster Warning Active';
    } else {
      DOM.statAlertLevel.textContent = 'NORMAL';
      DOM.statAlertLevel.style.color = 'var(--text-primary)';
      DOM.statAlertDetail.textContent = 'Advisory / Normal Operations';
    }
  }

  /* ==========================================================================
     HISTORY TABLE & EXPORT
     ========================================================================== */
  function renderHistoryTable() {
    if (!state.messageHistory.length) {
      DOM.historyTableBody.innerHTML = `
        <tr class="empty-row" id="emptyHistoryRow">
          <td colspan="5">No transmissions recorded during this station session.</td>
        </tr>`;
      return;
    }

    let rowsHtml = '';
    state.messageHistory.forEach((item) => {
      let badgeClass = 'pending';
      let badgeText = 'PENDING (TX_OK?)';

      if (item.status === 'CONFIRMED') {
        badgeClass = 'confirmed';
        badgeText = 'CONFIRMED (TX_OK)';
      } else if (item.status === 'FAILED') {
        badgeClass = 'failed';
        badgeText = 'FAILED';
      } else if (item.status === 'TIMEOUT') {
        badgeClass = 'failed';
        badgeText = 'TIMEOUT';
      }

      const priorityTagClass = item.priority.toLowerCase();

      rowsHtml += `
        <tr>
          <td class="table-time">${escapeHtml(item.time)}</td>
          <td><span class="priority-tag ${priorityTagClass}">${item.priority}</span></td>
          <td style="font-weight: 500;">
            ${escapeHtml(item.message)}
            <div style="font-size: 0.68rem; color: var(--text-muted); font-family: var(--font-mono);">
              ${escapeHtml(item.serialFrame)}
            </div>
          </td>
          <td>
            <span class="status-badge ${badgeClass}" title="${escapeHtml(item.details)}">
              ${badgeText}
            </span>
          </td>
          <td>
            <button class="btn btn-sm btn-subtle" onclick="window.resendMessage('${item.id}')" title="Reload message into composer">
              Load
            </button>
          </td>
        </tr>`;
    });

    DOM.historyTableBody.innerHTML = rowsHtml;
  }

  window.resendMessage = function (id) {
    const item = state.messageHistory.find(i => i.id === id);
    if (!item) return;

    DOM.messageInput.value = item.message;
    state.currentPriority = item.priority;
    DOM.priorityRadios.forEach(r => r.checked = (r.value === item.priority));

    updateAlertLevelStat();
    updateComposerPreview();
    DOM.messageInput.focus();
    showToast(`Loaded message ${id} into composer`, 'info');
  };

  function clearHistory() {
    if (!state.messageHistory.length) return;
    if (confirm('Clear all session transmission records from dashboard?')) {
      state.messageHistory = [];
      renderHistoryTable();
      showToast('Transmission log cleared', 'info');
    }
  }

  function exportHistoryCsv() {
    if (!state.messageHistory.length) {
      showToast('No records to export', 'warning');
      return;
    }

    let csvContent = 'data:text/csv;charset=utf-8,';
    csvContent += 'Timestamp,Priority,Broadcast Content,Serial Frame,Status,Details\r\n';

    state.messageHistory.forEach(item => {
      const row = [
        `"${item.time}"`,
        `"${item.priority}"`,
        `"${item.message.replace(/"/g, '""')}"`,
        `"${item.serialFrame.replace(/"/g, '""')}"`,
        `"${item.status}"`,
        `"${item.details ? item.details.replace(/"/g, '""') : ''}"`
      ];
      csvContent += row.join(',') + '\r\n';
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `lora_disaster_tx_log_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    showToast('Exported CSV Transmission Log', 'success');
  }

  /* ==========================================================================
     UI STATE & LOGGING HELPERS
     ========================================================================== */
  function updateUiConnectionState(connected) {
    if (connected) {
      DOM.connectionPulse.className = 'indicator-pulse online';
      DOM.connectionStatusText.className = 'indicator-label online';
      DOM.connectionStatusText.textContent = 'ONLINE (ESP32 LINKED)';

      DOM.connPill.className = 'connection-status-pill connected';
      DOM.connPillText.textContent = 'ESP32 CONNECTED';

      DOM.btnConnect.disabled = true;
      DOM.btnDisconnect.disabled = false;
      DOM.baudSelect.disabled = true;

      DOM.btnSendEmergency.disabled = false;
      DOM.rawCommandInput.disabled = false;
      DOM.btnSendRaw.disabled = false;

      DOM.statSerialLink.textContent = 'CONNECTED';
      DOM.statSerialLink.style.color = 'var(--accent-emerald)';
      DOM.statSerialDetail.textContent = `Baud: ${state.selectedBaud} • SX1278 Ready`;
    } else {
      DOM.connectionPulse.className = 'indicator-pulse';
      DOM.connectionStatusText.className = 'indicator-label';
      DOM.connectionStatusText.textContent = 'DISCONNECTED';

      DOM.connPill.className = 'connection-status-pill disconnected';
      DOM.connPillText.textContent = 'DEVICE OFFLINE';

      DOM.btnConnect.disabled = false;
      DOM.btnDisconnect.disabled = true;
      DOM.baudSelect.disabled = false;

      DOM.btnSendEmergency.disabled = true;
      DOM.rawCommandInput.disabled = true;
      DOM.btnSendRaw.disabled = true;

      DOM.statSerialLink.textContent = 'OFFLINE';
      DOM.statSerialLink.style.color = 'var(--accent-red)';
      DOM.statSerialDetail.textContent = 'ESP32 USB Disconnected';
    }
  }

  function updateTxUiState(transmitting) {
    if (transmitting) {
      DOM.connectionPulse.className = 'indicator-pulse transmitting';
      DOM.connectionStatusText.className = 'indicator-label transmitting';
      DOM.connectionStatusText.textContent = 'TRANSMITTING...';

      DOM.btnSendEmergency.disabled = true;
      DOM.sendBtnText.textContent = 'Transmitting LoRa... (Awaiting TX_OK)';
    } else {
      if (state.isConnected) {
        DOM.connectionPulse.className = 'indicator-pulse online';
        DOM.connectionStatusText.className = 'indicator-label online';
        DOM.connectionStatusText.textContent = 'ONLINE (ESP32 LINKED)';
        DOM.btnSendEmergency.disabled = false;
      }
      DOM.sendBtnText.textContent = 'Transmit LoRa Broadcast';
    }
  }

  function updateStatsDisplay() {
    DOM.statTotalSent.textContent = state.stats.totalDispatched;
    DOM.statOkCount.textContent = `${state.stats.confirmedOk} OK`;
    DOM.statErrCount.textContent = `${state.stats.failedCount} Err`;
  }

  function logConsole(message, cssClass = '') {
    const entry = document.createElement('div');
    entry.className = `console-entry ${cssClass}`;

    const timestamp = new Date().toLocaleTimeString();
    entry.innerHTML = `<span class="timestamp">[${timestamp}]</span> <span class="text">${escapeHtml(message)}</span>`;

    DOM.serialConsole.appendChild(entry);

    if (DOM.autoscrollCheck.checked) {
      DOM.serialConsole.scrollTop = DOM.serialConsole.scrollHeight;
    }
  }

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;

    DOM.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/[&<>"']/g, function (m) {
      switch (m) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return m;
      }
    });
  }

  /* ========================================================================
     GPS TELEMETRY & MANUAL DEMO MODE
     ======================================================================== */
  const DEMO_GPS_LOCATION = Object.freeze({ latitude: 22.243812, longitude: 84.817800, satellites: 3 });
  let gpsMap = null;
  let gpsMarker = null;

  function initGpsDashboard() {
    const demoButton = document.getElementById('btnGpsDemoMode');
    if (demoButton) demoButton.addEventListener('click', activateGpsDemoMode);

    const mapElement = document.getElementById('gpsMap');
    if (mapElement && typeof maplibregl !== 'undefined') {
      gpsMap = new maplibregl.Map({
        container: mapElement,
        style: 'https://tiles.openfreemap.org/styles/liberty',
        center: [84.817800, 22.243812],
        zoom: 12,
        attributionControl: true
      });
    } else if (mapElement) {
      setGpsStatus('MAP UNAVAILABLE', 'MapLibre could not be loaded. GPS status and coordinates will still update.', 'unavailable');
    }
  }

  function handleGpsSerialLine(rawLine) {
    const parts = rawLine.split('|').map(part => part.trim());
    if (parts[0] !== 'SOS_RX') return;

    if (parts.length === 4 && parts[1] === 'NO_GPS' && parts[2] === 'NO_GPS' && parts[3] === '0') {
      clearGpsLocation();
      setGpsStatus('GPS UNAVAILABLE', 'GPS unavailable on remote node. Activate Demo Mode manually to display simulated location.', 'unavailable');
      return;
    }

    if (parts.length !== 4) {
      clearGpsLocation();
      setGpsStatus('GPS DATA INVALID', 'Received SOS_RX data in an invalid format.', 'unavailable');
      return;
    }

    const latitude = Number(parts[1]);
    const longitude = Number(parts[2]);
    const satellites = Number(parts[3]);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 || !Number.isInteger(satellites) || satellites < 0) {
      clearGpsLocation();
      setGpsStatus('GPS DATA INVALID', 'Received SOS_RX coordinates or satellite count outside valid ranges.', 'unavailable');
      return;
    }

    showGpsLocation({ latitude, longitude, satellites }, 'LIVE', 'Live GPS fix received from SOS_RX.', 'live');
  }

  function clearGpsLocation() {
    ['gpsLatitude', 'gpsLongitude', 'gpsSatellites'].forEach(id => {
      const element = document.getElementById(id);
      if (element) element.textContent = '--';
    });
    if (gpsMarker) {
      gpsMarker.remove();
      gpsMarker = null;
    }
  }

  function activateGpsDemoMode() {
    showGpsLocation(DEMO_GPS_LOCATION, 'SIMULATED / DEMO', 'Demo Mode active. These coordinates are simulated.', 'demo');
    showToast('GPS Demo Mode activated (22.243812, 84.817800)', 'info');
  }

  function showGpsLocation(location, label, message, mode) {
    const latitude = document.getElementById('gpsLatitude');
    const longitude = document.getElementById('gpsLongitude');
    const satellites = document.getElementById('gpsSatellites');
    if (latitude) latitude.textContent = location.latitude.toFixed(6);
    if (longitude) longitude.textContent = location.longitude.toFixed(6);
    if (satellites) satellites.textContent = String(location.satellites);
    setGpsStatus(label, message, mode);

    if (gpsMap && typeof maplibregl !== 'undefined') {
      const mapPosition = [location.longitude, location.latitude];
      if (gpsMarker) gpsMarker.remove();
      gpsMarker = new maplibregl.Marker({ color: mode === 'demo' ? '#f59e0b' : '#dc2626' }).setLngLat(mapPosition).addTo(gpsMap);
      gpsMarker.setPopup(new maplibregl.Popup({ offset: 25 }).setHTML(`<strong>${label}</strong><br>Lat: ${location.latitude.toFixed(6)}<br>Lon: ${location.longitude.toFixed(6)}<br>Satellites: ${location.satellites}`));
      gpsMap.flyTo({ center: mapPosition, zoom: 15 });
      gpsMap.resize();
    }
  }

  function setGpsStatus(label, message, mode) {
    const status = document.getElementById('gpsModeStatus');
    const text = document.getElementById('gpsStatusText');
    if (status) {
      status.textContent = label;
      status.dataset.mode = mode;
    }
    if (text) text.textContent = message;
  }

  // Initialize once DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
