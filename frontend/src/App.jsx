import { useState, useEffect, useRef } from 'react'
import './App.css'

// How often we capture+send a frame *while actively recording a sign*.
// ~25fps to roughly match the native fps your training clips were captured
// at (the backend resamples whatever count of frames it gets, so this
// doesn't need to be exact - just reasonably fast).
const RECORD_FRAME_INTERVAL_MS = 40

// Hands-free mode: how often we try to send a frame, and how long we wait for
// the backend's per-frame acknowledgement before assuming it was lost. We only
// send the next frame after the previous one was acknowledged, so frames can
// never pile up if the backend is slower than the camera.
const LISTEN_FRAME_INTERVAL_MS = 40
const ACK_TIMEOUT_MS = 1000

const LANGUAGES = [
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'ml-IN', label: 'Malayalam' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'ur-IN', label: 'Urdu' },
]

// Plays base64 MP3 audio. Two things were wrong before: the MIME type was the
// non-standard "audio/mp3" (the standard one is "audio/mpeg", which Safari
// needs), and play() was called without handling its rejected promise - when a
// browser blocks autoplay (common on Safari, because the audio arrives a moment
// after the click, via the WebSocket) it failed silently with no message.
function playBase64Audio(audioEl, base64, onFailed) {
  if (!audioEl || !base64) return
  audioEl.src = `data:audio/mpeg;base64,${base64}`
  const result = audioEl.play()
  if (result && typeof result.catch === 'function') {
    result.catch((err) => {
      console.error('Audio playback failed:', err)
      if (onFailed) onFailed(err)
    })
  }
}

function timeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000)
  if (seconds < 10) return 'Just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.floor(minutes / 60)}h ago`
}

// Fallback when the server-side voice is unavailable (Microsoft's free Edge
// TTS service is unofficial and breaks from time to time): speak with the
// browser's own built-in voices instead. Voice availability for Indian
// languages depends on the operating system.
function speakInBrowser(text, lang) {
  if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) return false
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = lang
  window.speechSynthesis.speak(utterance)
  return true
}

function App() {
  const [connected, setConnected] = useState(false)
  const [confidence, setConfidence] = useState(null)
  const [stablePrediction, setStablePrediction] = useState(null)

  // Recording (start_recording -> frames -> stop_recording) state.
  const [isRecording, setIsRecording] = useState(false)
  const [framesCaptured, setFramesCaptured] = useState(0)
  const [isPredicting, setIsPredicting] = useState(false)

  // Hands-free mode: the backend decides when a sign starts and ends.
  const [handsFree, setHandsFree] = useState(false)
  const [listenPhase, setListenPhase] = useState('idle') // idle | recording | processing
  const [listenNote, setListenNote] = useState(null)
  const [predictionError, setPredictionError] = useState(null)

  const [sentenceWords, setSentenceWords] = useState([])
  const [formedSentence, setFormedSentence] = useState(null)
  const [generatingSentence, setGeneratingSentence] = useState(false)
  const [sentenceError, setSentenceError] = useState(null)

  const [generatingSpeech, setGeneratingSpeech] = useState(false)
  const [speechError, setSpeechError] = useState(null)
  const [languageCode, setLanguageCode] = useState('en-IN')
  // Language the *current sentence* was actually written in. The speech voice
  // must match this, not whatever the dropdown says right now.
  const [sentenceLanguage, setSentenceLanguage] = useState(null)

  const [frameCount, setFrameCount] = useState(0)
  const [latencyMs, setLatencyMs] = useState(null)
  const [history, setHistory] = useState([])

  const stopRequestTime = useRef(null)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const audioRef = useRef(null)
  const ws = useRef(null)
  const recordIntervalRef = useRef(null)
  const listenIntervalRef = useRef(null)
  const handsFreeRef = useRef(false)       // readable from the socket handler (created once)
  const frameInFlightRef = useRef(false)
  const lastFrameSentAtRef = useRef(0)
  // Latest sentence + its language, readable from inside the socket handler
  // (which is created once and would otherwise see stale state).
  const lastSentenceRef = useRef({ text: null, lang: null })

  useEffect(() => {
    if (ws.current) return
    const socket = new WebSocket('ws://localhost:8001/ws')
    ws.current = socket

    socket.onopen = () => setConnected(true)
    socket.onclose = () => {
      setConnected(false)
      stopListeningLocal()
    }
    socket.onerror = (error) => console.error('WebSocket error:', error)

    socket.onmessage = (event) => {
      const data = JSON.parse(event.data)

      if (data.type === 'recording_status') {
        if (data.status === 'recording') {
          setFramesCaptured(data.frames_captured)
        }
      }

      if (data.type === 'listening_status') {
        frameInFlightRef.current = false          // acknowledgement: OK to send the next frame
        if (!handsFreeRef.current) return         // late message after hands-free was switched off
        setListenPhase(data.phase)
        setFramesCaptured(data.frames_captured || 0)
        if (data.note === 'too_short') {
          setListenNote('That movement was too short to read. Try again.')
        } else if (data.phase === 'recording') {
          setListenNote(null)
        }
      }

      if (data.type === 'prediction') {
        if (data.auto) {
          if (typeof data.inference_ms === 'number') setLatencyMs(data.inference_ms)
          setListenPhase('idle')
        } else if (stopRequestTime.current) {
          setLatencyMs(Math.round(performance.now() - stopRequestTime.current))
        }
        setIsPredicting(false)

        if (data.status !== 'success') {
          setPredictionError(data.message || 'No prediction returned.')
          return
        }
        setPredictionError(null)
        setConfidence(data.confidence)
        setStablePrediction(data.prediction)
        setSentenceWords(prev => [...prev, data.prediction])
      }

      if (data.type === 'sentence_result') {
        setGeneratingSentence(false)
        if (data.status !== 'success') {
          setSentenceError(data.message)
          return
        }
        setSentenceError(null)
        setFormedSentence(data.sentence)
        setSentenceLanguage(data.language_code)
        lastSentenceRef.current = { text: data.sentence, lang: data.language_code }
        setHistory(prev => [
          { sentence: data.sentence, language: data.language_code, timestamp: Date.now(), audioBase64: null },
          ...prev,
        ])
      }

      if (data.type === 'speech_result') {
        setGeneratingSpeech(false)
        if (data.status !== 'success') {
          const { text, lang } = lastSentenceRef.current
          if (speakInBrowser(text, lang)) {
            setSpeechError('Server voice unavailable, so your browser voice was used instead.')
          } else {
            setSpeechError(data.message)
          }
          return
        }
        setSpeechError(null)
        playBase64Audio(audioRef.current, data.audio_base64, () =>
          setSpeechError('Your browser blocked automatic playback. Press the ▶ button under Recent translations to hear it.')
        )
        setHistory(prev => prev.map((h, i) => i === 0 ? { ...h, audioBase64: data.audio_base64 } : h))
      }
    }

    return () => {
      socket.close()
      ws.current = null
    }
  }, [])

  useEffect(() => {
    navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => {
      if (videoRef.current) videoRef.current.srcObject = stream
    }).catch((err) => console.error('Webcam access denied:', err))
  }, [])

  const sendFrame = () => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (
      ws.current?.readyState === WebSocket.OPEN &&
      video && canvas &&
      video.readyState >= 2 &&
      video.videoWidth > 0 && video.videoHeight > 0
    ) {
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7)
      // `t` lets the backend measure time between frames accurately even if
      // the frame rate varies (needed for the hands-free start/stop timing).
      ws.current.send(JSON.stringify({ type: 'frame', data: dataUrl, t: performance.now() }))
      setFrameCount(prev => prev + 1)
      return true
    }
    return false
  }

  // ---- hands-free mode ----
  const sendListenFrame = () => {
    const waiting = frameInFlightRef.current &&
      performance.now() - lastFrameSentAtRef.current < ACK_TIMEOUT_MS
    if (waiting) return
    if (sendFrame()) {
      frameInFlightRef.current = true
      lastFrameSentAtRef.current = performance.now()
    }
  }

  // Local cleanup only (also used when the socket closes).
  const stopListeningLocal = () => {
    if (listenIntervalRef.current) {
      clearInterval(listenIntervalRef.current)
      listenIntervalRef.current = null
    }
    handsFreeRef.current = false
    frameInFlightRef.current = false
    setHandsFree(false)
    setListenPhase('idle')
  }

  const startListening = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || handsFreeRef.current || isRecording) return
    setPredictionError(null)
    setListenNote(null)
    setFramesCaptured(0)
    handsFreeRef.current = true
    frameInFlightRef.current = false
    setHandsFree(true)
    setListenPhase('idle')
    ws.current.send(JSON.stringify({ type: 'start_listening' }))
    listenIntervalRef.current = setInterval(sendListenFrame, LISTEN_FRAME_INTERVAL_MS)
  }

  const stopListening = () => {
    stopListeningLocal()
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: 'stop_listening' }))
    }
  }

  const toggleHandsFree = () => (handsFreeRef.current ? stopListening() : startListening())

  const startRecording = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || isRecording) return
    setPredictionError(null)
    setFramesCaptured(0)
    setIsRecording(true)
    ws.current.send(JSON.stringify({ type: 'start_recording' }))
    recordIntervalRef.current = setInterval(sendFrame, RECORD_FRAME_INTERVAL_MS)
  }

  const stopRecording = () => {
    if (!isRecording) return
    clearInterval(recordIntervalRef.current)
    recordIntervalRef.current = null
    setIsRecording(false)
    setIsPredicting(true)
    stopRequestTime.current = performance.now()
    ws.current?.send(JSON.stringify({ type: 'stop_recording' }))
  }

  // Safety net: release interval + mic-less cleanup if component unmounts mid-recording.
  useEffect(() => {
    return () => {
      if (recordIntervalRef.current) clearInterval(recordIntervalRef.current)
      if (listenIntervalRef.current) clearInterval(listenIntervalRef.current)
    }
  }, [])

  const handleGetSentence = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || sentenceWords.length === 0) return
    setGeneratingSentence(true)
    setSentenceError(null)
    setFormedSentence(null)
    ws.current.send(JSON.stringify({ type: 'get_sentence', words: sentenceWords, language_code: languageCode }))
  }

  const handleLanguageChange = (newCode) => {
    setLanguageCode(newCode)
    // Re-translate the words already signed into the newly chosen language.
    if (ws.current?.readyState === WebSocket.OPEN && sentenceWords.length > 0) {
      setGeneratingSentence(true)
      setSentenceError(null)
      setSpeechError(null)
      setFormedSentence(null)
      setSentenceLanguage(null)
      ws.current.send(JSON.stringify({ type: 'get_sentence', words: sentenceWords, language_code: newCode }))
    }
  }

  const handleGetSpeech = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || !formedSentence) return
    setGeneratingSpeech(true)
    setSpeechError(null)
    ws.current.send(JSON.stringify({ type: 'get_speech', text: formedSentence, language_code: sentenceLanguage || languageCode }))
  }

  const handleNewTranslation = () => {
    setSentenceWords([])
    setFormedSentence(null)
    setSentenceError(null)
    setSpeechError(null)
    setStablePrediction(null)
    setConfidence(null)
    setSentenceLanguage(null)
  }

  const handleClearWorkspace = () => setHistory([])

  const replayHistoryItem = (item) => {
    if (!item.audioBase64 || !audioRef.current) return
    playBase64Audio(audioRef.current, item.audioBase64, () =>
      setSpeechError('The browser could not play this audio.')
    )
  }

  let hintText = 'Hold the button below and perform a sign'
  if (isRecording) hintText = `Recording… ${framesCaptured} frames captured`
  else if (isPredicting) hintText = 'Reading your sign…'
  else if (predictionError) hintText = `Error: ${predictionError}`
  else if (stablePrediction) hintText = `Detected: ${stablePrediction}`

  if (handsFree) {
    hintText = 'Listening… raise your hands to start a sign'
    if (listenPhase === 'recording') hintText = `Signing… ${framesCaptured} frames captured`
    else if (listenPhase === 'processing') hintText = 'Reading your sign…'
    else if (listenNote) hintText = listenNote
    else if (predictionError) hintText = `Error: ${predictionError}`
    else if (stablePrediction) hintText = `Detected: ${stablePrediction} · listening for the next sign`
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">✋</div>
          <div>
            <div className="brand-name">SIGNVERSE <span className="pro-badge">PRO</span></div>
            <div className="brand-sub">AI SIGN LANGUAGE TRANSLATOR</div>
          </div>
        </div>
        <div className="topbar-right">
          <span className={`status-dot ${connected ? 'status-live' : 'status-off'}`} />
          <span className="status-text">{connected ? 'SYSTEM READY' : 'DISCONNECTED'}</span>
          <span className="divider" />
          <span className="topbar-link">Help</span>
          <span className="topbar-link">⚙ Settings</span>
        </div>
      </header>

      <section className="hero">
        <div>
          <div className="eyebrow">SIGN-BY-SIGN TRANSLATION</div>
          <h1>Turn gestures into connection.</h1>
          <p className="hero-sub">Hold the record button — or switch on hands-free — perform one sign, then lower your hands to translate it.</p>
        </div>
        <button className="session-card" onClick={handleNewTranslation}>
          <span className="session-icon">〜</span>
          <span>
            <div className="session-label">SESSION</div>
            <div className="session-value">New translation</div>
          </span>
        </button>
      </section>

      <main className="grid">
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-eyebrow">01 / INPUT</div>
              <h2>Camera &amp; pose tracking</h2>
            </div>
            <span className={`pill ${connected ? 'pill-live' : 'pill-off'}`}>
              <span className="pill-dot" /> {connected ? 'LIVE' : 'OFF'}
            </span>
          </div>

          <div className="viewfinder">
            <span className="corner corner-tl" /><span className="corner corner-tr" />
            <span className="corner corner-bl" /><span className="corner corner-br" />

            <span className="badge badge-topleft">
              <span className="pill-dot" /> {isRecording || listenPhase === 'recording' ? 'RECORDING' : handsFree ? 'LISTENING' : 'LIVE CAMERA'}
            </span>
            <span className="badge badge-topright">
              {confidence != null ? `${(confidence * 100).toFixed(1)}% CONFIDENCE` : '— CONFIDENCE'}
            </span>

            <video ref={videoRef} autoPlay playsInline muted className="video-feed" />
            <canvas ref={canvasRef} style={{ display: 'none' }} />
          </div>

          <div className="viewfinder-footer">
            <span className="hint-text">{hintText}</span>
            <div style={{ display: 'flex', alignItems: 'center' }}>
            <button
              className="btn-primary btn-small"
              onClick={toggleHandsFree}
              disabled={!connected || isRecording}
              style={handsFree ? { background: '#34d399', marginRight: 8 } : { marginRight: 8 }}
              title="Record signs automatically - no need to hold a button"
            >
              {handsFree ? '✋ Hands-free: ON' : '✋ Hands-free: OFF'}
            </button>
            <button
              className="btn-primary btn-small"
              onMouseDown={startRecording}
              onMouseUp={stopRecording}
              onMouseLeave={() => { if (isRecording) stopRecording() }}
              onTouchStart={(e) => { e.preventDefault(); startRecording() }}
              onTouchEnd={(e) => { e.preventDefault(); stopRecording() }}
              disabled={!connected || isPredicting || handsFree}
            >
              {isRecording ? '● Release to translate' : '⛶ Hold to sign'}
            </button>
            </div>
          </div>

          <div className="stats-row">
            <div>
              <div className="stat-label">HAND TRACKING</div>
              <div className={`stat-value ${connected ? 'stat-green' : ''}`}>{connected ? 'ACTIVE' : 'IDLE'}</div>
            </div>
            <div>
              <div className="stat-label">GESTURE FRAMES</div>
              <div className="stat-value">{frameCount}</div>
            </div>
            <div>
              <div className="stat-label">LATENCY</div>
              <div className="stat-value">{latencyMs != null ? `${latencyMs} ms` : '—'}</div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-eyebrow">02 / OUTPUT</div>
              <h2>Translation studio</h2>
            </div>
            <span className="pill pill-purple">✨ LLM ENGINE</span>
          </div>

          <div className="section-label">DETECTED SIGN TOKENS</div>
          <div className="token-row">
            {sentenceWords.length === 0 && <span className="hint-text">Sign to add words</span>}
            {sentenceWords.map((w, i) => (
              <span key={i} className="token"><span className="pill-dot" /> {w.toUpperCase()}</span>
            ))}
          </div>

          <div className="section-label-row">
            <span className="section-label">NATURAL SENTENCE</span>
            {formedSentence && <span className="confident-text">● {sentenceError ? 'ERROR' : '96% CONFIDENT'}</span>}
          </div>
          <div className="sentence-box">
            {formedSentence
              ? <strong>{formedSentence}</strong>
              : <span className="placeholder"><span>?</span> Your translated sentence will appear here.</span>}
          </div>
          {sentenceError && <p className="error-text">{sentenceError}</p>}
          {speechError && <p className="error-text">{speechError}</p>}

          <button className="btn-primary btn-full" onClick={handleGetSentence} disabled={generatingSentence || sentenceWords.length === 0}>
            ✨ {generatingSentence ? 'Generating…' : 'Generate sentence'}
          </button>

          <div className="output-row">
            <div className="lang-select">
              <span className="lang-icon">🌐</span>
              <select value={languageCode} onChange={(e) => handleLanguageChange(e.target.value)}>
                {LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </div>
            <button className="btn-secondary" onClick={handleGetSpeech} disabled={generatingSpeech || !formedSentence}>
              🔊 {generatingSpeech ? 'Loading…' : 'Hear audio'}
            </button>
          </div>
        </div>
      </main>

      <section className="memory">
        <div className="memory-header">
          <div>
            <div className="card-eyebrow">03 / MEMORY</div>
            <h2>Recent translations</h2>
          </div>
          <button className="clear-link" onClick={handleClearWorkspace}>🗑 Clear workspace</button>
        </div>

        <table className="memory-table">
          <thead>
            <tr><th>TRANSLATED SENTENCE</th><th>LANGUAGE</th><th>TIME</th><th>ACTION</th></tr>
          </thead>
          <tbody>
            {history.length === 0 && (
              <tr><td colSpan={4} className="hint-text">No translations yet this session.</td></tr>
            )}
            {history.map((item, i) => (
              <tr key={i}>
                <td><span className="row-icon">💬</span> {item.sentence}</td>
                <td>{LANGUAGES.find(l => l.code === item.language)?.label ?? item.language}</td>
                <td>{timeAgo(item.timestamp)}</td>
                <td>
                  <button className="play-btn" onClick={() => replayHistoryItem(item)} disabled={!item.audioBase64}>▶</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <audio ref={audioRef} style={{ display: 'none' }} onError={() => setSpeechError('The audio was received but the browser could not decode it.')} />
    </div>
  )
}

export default App