import { useState, useEffect, useRef } from 'react'
import './App.css'

const SEND_INTERVAL_MS = 500
const VOTE_WINDOW = 5   // majority-vote over the last 5 predictions

const LANGUAGES = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'ta-IN', label: 'Tamil' },
]

function App() {
  const [connected, setConnected] = useState(false)
  const [prediction, setPrediction] = useState(null)
  const [confidence, setConfidence] = useState(null)
  const [stablePrediction, setStablePrediction] = useState(null)

  const [sentenceWords, setSentenceWords] = useState([])
  const [formedSentence, setFormedSentence] = useState(null)
  const [forming, setForming] = useState(false)
  const [languageCode, setLanguageCode] = useState('en-IN')

  const recentPreds = useRef([])
  const lastAppendedWord = useRef(null)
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
        if (data.status !== 'success') return
        setPrediction(data.prediction)
        setConfidence(data.confidence)

        recentPreds.current = [...recentPreds.current, data.prediction].slice(-VOTE_WINDOW)
        const counts = {}
        recentPreds.current.forEach(p => { counts[p] = (counts[p] || 0) + 1 })
        const majority = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]
        setStablePrediction(majority)

        // Only append to the sentence buffer when the majority-vote word
        // actually changes - otherwise holding one sign for a few seconds
        // would push it into the buffer a dozen times.
        if (majority !== lastAppendedWord.current) {
          lastAppendedWord.current = majority
          setSentenceWords(prev => [...prev, majority])
        }
      }

      if (data.type === 'sentence') {
        setForming(false)
        if (data.status !== 'success') {
          console.error('Sentence formation failed:', data.message)
          return
        }
        setFormedSentence(data.sentence)
        if (audioRef.current) {
          audioRef.current.src = `data:audio/mp3;base64,${data.audio_base64}`
          audioRef.current.play()
        }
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

  useEffect(() => {
    const interval = setInterval(() => {
      const video = videoRef.current
      const canvas = canvasRef.current

      // readyState >= 2 (HAVE_CURRENT_DATA) means the video actually has a
      // decoded frame to draw. Without this check, the interval can fire
      // before the webcam stream is ready, producing a 0x0 or empty canvas
      // that toDataURL turns into a JPEG the backend's PIL.Image.open() can't
      // parse - that's the "Failed to decode frame" error.
      if (
        ws.current?.readyState === WebSocket.OPEN &&
        video && canvas &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      ) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.7)
        ws.current.send(JSON.stringify({ type: 'frame', data: dataUrl }))
      }
    }, SEND_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [])

  const handleFormSentence = () => {
    if (ws.current?.readyState !== WebSocket.OPEN || sentenceWords.length === 0) return
    setForming(true)
    setFormedSentence(null)
    ws.current.send(JSON.stringify({
      type: 'form_sentence',
      words: sentenceWords,
      language_code: languageCode,
    }))
  }

  const handleClear = () => {
    setSentenceWords([])
    setFormedSentence(null)
    lastAppendedWord.current = null
  }

  return (
    <div className="app">
      <h1>ISL Recognition</h1>
      <p>Status: {connected ? '🟢 Connected' : '🔴 Disconnected'}</p>

      <div style={{ position: 'relative', width: 480 }}>
        <video ref={videoRef} autoPlay playsInline muted width={480} height={360} />
        <div style={{
          position: 'absolute', bottom: 10, left: 10, right: 10,
          background: 'rgba(0,0,0,0.6)', color: 'white', padding: '8px 12px',
          borderRadius: 6, fontSize: 20, textAlign: 'center'
        }}>
          {stablePrediction ?? '...'}
        </div>
      </div>

      <canvas ref={canvasRef} style={{ display: 'none' }} />

      <div className="prediction-box">
        <p>Raw (this frame): {prediction ?? '...'} {confidence != null && `(${(confidence * 100).toFixed(1)}%)`}</p>
        <p><strong>Stable (majority vote): {stablePrediction ?? '...'}</strong></p>
      </div>

      <div className="sentence-box" style={{ marginTop: 24, borderTop: '1px solid #ccc', paddingTop: 16 }}>
        <h2>Sentence formation</h2>
        <p>Buffered words: {sentenceWords.length ? sentenceWords.join(' ') : '(none yet - sign to add words)'}</p>

        <select value={languageCode} onChange={(e) => setLanguageCode(e.target.value)}>
          {LANGUAGES.map(l => (
            <option key={l.code} value={l.code}>{l.label}</option>
          ))}
        </select>

        <button onClick={handleFormSentence} disabled={forming || sentenceWords.length === 0}>
          {forming ? 'Forming...' : 'Form Sentence'}
        </button>
        <button onClick={handleClear}>Clear</button>

        {/* Always mounted (just hidden) so audioRef.current exists before the
            first 'sentence' message arrives - conditionally rendering this
            with formedSentence && ... would make the ref null on first use. */}
        <div style={{ marginTop: 12, display: formedSentence ? 'block' : 'none' }}>
          <p><strong>{formedSentence}</strong></p>
          <audio ref={audioRef} controls />
        </div>
      </div>
    </div>
  )
}

export default App