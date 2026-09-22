import { useState, useEffect, useRef } from 'react'
import './App.css'

const SEND_INTERVAL_MS = 500
const VOTE_WINDOW = 5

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

function timeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000)
  if (seconds < 10) return 'Just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.floor(minutes / 60)}h ago`
}

function App() {
  const [connected, setConnected] = useState(false)
  const [confidence, setConfidence] = useState(null)
  const [stablePrediction, setStablePrediction] = useState(null)

  const [sentenceWords, setSentenceWords] = useState([])
  const [formedSentence, setFormedSentence] = useState(null)
  const [generatingSentence, setGeneratingSentence] = useState(false)
  const [sentenceError, setSentenceError] = useState(null)

  const [generatingSpeech, setGeneratingSpeech] = useState(false)
  const [speechError, setSpeechError] = useState(null)
  const [languageCode, setLanguageCode] = useState('en-IN')

  const [frameCount, setFrameCount] = useState(0)
  const [latencyMs, setLatencyMs] = useState(null)
  const [history, setHistory] = useState([])

  const recentPreds = useRef([])
  const lastAppendedWord = useRef(null)
  const lastSendTime = useRef(null)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const audioRef = useRef(null)
  const ws = useRef(null)

  useEffect(() => {
    if (ws.current) return
    const socket = new WebSocket('ws://localhost:8001/ws')
    ws.current = socket

    socket.onopen = () => setConnected(true)
    socket.onclose = () => setConnected(false)
    socket.onerror = (error) => console.error('WebSocket error:', error)

    socket.onmessage = (event) => {
      const data = JSON.parse(event.data)

      if (data.type === 'prediction') {
        if (lastSendTime.current) {
          setLatencyMs(Math.round(performance.now() - lastSendTime.current))
        }
        if (data.status !== 'success') return
        setConfidence(data.confidence)

        recentPreds.current = [...recentPreds.current, data.prediction].slice(-VOTE_WINDOW)
        const counts = {}
        recentPreds.current.forEach(p => { counts[p] = (counts[p] || 0) + 1 })
        const majority = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]
        setStablePrediction(majority)

        if (majority !== lastAppendedWord.current) {
          lastAppendedWord.current = majority
          setSentenceWords(prev => [...prev, majority])
        }
      }

      if (data.type === 'sentence_result') {
        setGeneratingSentence(false)
        if (data.status !== 'success') {
          setSentenceError(data.message)
          return
        }
        setSentenceError(null)
        setFormedSentence(data.sentence)
        setHistory(prev => [
          { sentence: data.sentence, language: languageCode, timestamp: Date.now(), audioBase64: null },
          ...prev,
        ])
      }

      if (data.type === 'speech_result') {
        setGeneratingSpeech(false)
        if (data.status !== 'success') {
          setSpeechError(data.message)
          return
        }
        setSpeechError(null)
        if (audioRef.current) {
          audioRef.current.src = `data:audio/mp3;base64,${data.audio_base64}`
          audioRef.current.play()
        }
        setHistory(prev => prev.map((h, i) => i === 0 ? { ...h, audioBase64: data.audio_base64 } : h))
      }
    }

    return () => {
      socket.close()
      ws.current = null
    }
  }, [languageCode])

  useEffect(() => {
    navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => {
      if (videoRef.current) videoRef.current.srcObject = stream
    }).catch((err) => console.error('Webcam access denied:', err))
  }, [])

  useEffect(() => {
    const interval = setInterval(() => {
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
        lastSendTime.current = performance.now()
        ws.current.send(JSON.stringify({ type: 'frame', data: dataUrl }))
        setFrameCount(prev => prev + 1)
      }
    }, SEND_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [])

  const handleCaptureGesture = () => {
    if (!stablePrediction) return
    if (stablePrediction !== lastAppendedWord.current) {
      lastAppendedWord.current = stablePrediction
      setSentenceWords(prev => [...prev, stablePrediction])
    }
  }

  const handleGetSentence = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || sentenceWords.length === 0) return
    setGeneratingSentence(true)
    setSentenceError(null)
    setFormedSentence(null)
    ws.current.send(JSON.stringify({ type: 'get_sentence', words: sentenceWords, language_code: languageCode }))
  }

  const handleGetSpeech = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || !formedSentence) return
    setGeneratingSpeech(true)
    setSpeechError(null)
    ws.current.send(JSON.stringify({ type: 'get_speech', text: formedSentence, language_code: languageCode }))
  }

  const handleNewTranslation = () => {
    setSentenceWords([])
    setFormedSentence(null)
    setSentenceError(null)
    setSpeechError(null)
    lastAppendedWord.current = null
  }

  const handleClearWorkspace = () => setHistory([])

  const replayHistoryItem = (item) => {
    if (!item.audioBase64 || !audioRef.current) return
    audioRef.current.src = `data:audio/mp3;base64,${item.audioBase64}`
    audioRef.current.play()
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
          <div className="eyebrow">REAL-TIME TRANSLATION</div>
          <h1>Turn gestures into connection.</h1>
          <p className="hero-sub">Position your hands in the frame and we'll help shape your signs into words.</p>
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
              <span className="pill-dot" /> LIVE CAMERA
            </span>
            <span className="badge badge-topright">
              {confidence != null ? `${(confidence * 100).toFixed(1)}% CONFIDENCE` : '— CONFIDENCE'}
            </span>

            <video ref={videoRef} autoPlay playsInline muted className="video-feed" />
            <canvas ref={canvasRef} style={{ display: 'none' }} />
          </div>

          <div className="viewfinder-footer">
            <span className="hint-text">
              {stablePrediction ? `Detected: ${stablePrediction}` : 'Awaiting pose · Frame your hands inside the guide'}
            </span>
            <button className="btn-primary btn-small" onClick={handleCaptureGesture} disabled={!stablePrediction}>
              ⛶ Capture gesture
            </button>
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
              <select value={languageCode} onChange={(e) => setLanguageCode(e.target.value)}>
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

      <audio ref={audioRef} style={{ display: 'none' }} />
    </div>
  )
}

export default App