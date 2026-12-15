// Video verification capture — in-browser recording + upload fallback.
//
// The driver records ONE continuous video while on-screen prompts
// advance in sequence: look straight (~5s) → turn head left (~5s)
// → turn head right (~5s) → stop. A member of the team watches
// the video to confirm it is the driver and that they turned their
// head as asked. No automatic face matching is used — this is a
// human review step, and the video is verification material, not
// a photograph for the public site (the "no human photographs"
// design rule covers marketing imagery, not this).
//
// Recording uses getUserMedia + MediaRecorder. When the camera is
// blocked, missing, or recording is unsupported, the component
// says so in plain language and offers the file-upload fallback
// (MP4 / WebM, up to 50 MB). A chosen file uploads straight away
// — the preview stays so the driver can check it and replace it.
// A camera recording still previews first and is only uploaded
// when the driver taps "Use this video", so a bad take is never
// sent by accident.
//
// The finished video is uploaded to the kyc-videos bucket through
// uploadKycVideo() (src/lib/kycData.ts) and the storage path is
// reported to the parent through onVideoReady — the parent (the
// onboarding KYC step) keeps the path and submits it with the SSN
// and the ID photo. Until migration 0017 is applied the upload
// fails with the plain "not set up yet" error from kycData.ts.

import { useCallback, useEffect, useRef, useState } from 'react'
import PillButton from './PillButton'
import { errorMessage } from '../lib/format'
import {
  ALLOWED_KYC_VIDEO_TYPES,
  MAX_KYC_VIDEO_SIZE,
  uploadKycVideo,
} from '../lib/kycData'
import {
  clearPendingVideo,
  listPendingVideos,
  stashPendingVideo,
} from '../lib/pendingUploads'
import { supabase } from '../lib/supabase'
import LoadingScreen from './LoadingScreen'

/** One prompt per recording segment, ~5 seconds each. */
const PROMPTS = [
  'Look straight at the camera',
  'Turn your head to the left',
  'Turn your head to the right',
] as const

const PROMPT_SECONDS = 5
const TOTAL_SECONDS = PROMPTS.length * PROMPT_SECONDS

type CapturePhase =
  | 'idle'
  | 'starting'
  | 'preview'
  | 'recording'
  | 'recorded'
  | 'uploading'

interface VideoCaptureProps {
  /** Called with the storage path once a video is uploaded. */
  onVideoReady: (videoPath: string) => void
  /** Storage path of a video already uploaded this session, if any. */
  existingVideoPath?: string | null
  /** Disable all controls while the parent step is saving. */
  disabled?: boolean
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const type of ['video/webm', 'video/mp4']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

export default function VideoCapture({
  onVideoReady,
  existingVideoPath,
  disabled,
}: VideoCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timersRef = useRef<number[]>([])
  const previewUrlRef = useRef<string | null>(null)
  const [phase, setPhase] = useState<CapturePhase>('idle')
  const [error, setError] = useState('')
  const [promptIndex, setPromptIndex] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null)
  const [recordedName, setRecordedName] = useState('verification-video.webm')
  const [uploadingFile, setUploadingFile] = useState(false)
  const [savedPath, setSavedPath] = useState<string | null>(
    existingVideoPath ?? null,
  )
  /** True once a stashed recording has been restored as the
   *  preview on this mount (see the restore effect below). */
  const restoredRef = useRef(false)

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id))
    timersRef.current.forEach((id) => window.clearInterval(id))
    timersRef.current = []
  }, [])

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }, [])

  // Stop the camera when the component goes away — a live camera
  // must never be left running after the driver leaves the step.
  // The preview URL is tracked in a ref so the unmount cleanup
  // always revokes the current one.
  useEffect(() => {
    previewUrlRef.current = previewUrl
  }, [previewUrl])

  useEffect(() => {
    return () => {
      clearTimers()
      stopStream()
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [clearTimers, stopStream])

  // Restore a recording that a page reload cut off: the
  // recording was stashed on the device the moment it stopped
  // (see onstop below). It is restored as the preview — never
  // uploaded on its own — so the driver can tap "Use this
  // video" or record again. A video already uploaded this
  // session takes precedence, and a confirmed stash (a picked
  // file, or a recording already being uploaded) is left for
  // the shell's resume, which uploads it.
  useEffect(() => {
    if (restoredRef.current) return
    let cancelled = false
    void (async () => {
      try {
        const { data } = await supabase.auth.getUser()
        if (!data.user || cancelled) return
        const pending = await listPendingVideos(data.user.id)
        const item = pending.find((entry) => !entry.confirmed)
        if (!item || cancelled) return
        if (savedPath) return
        restoredRef.current = true
        const url = URL.createObjectURL(item.file)
        if (previewUrlRef.current) {
          URL.revokeObjectURL(previewUrlRef.current)
        }
        setPreviewUrl(url)
        setRecordedBlob(item.file)
        setRecordedName(item.fileName)
        setPhase('recorded')
      } catch {
        // Stash unavailable — the recording step still works
        // for this visit; only a reload before confirming
        // loses the take.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [savedPath])

  function resetCapture() {
    clearTimers()
    stopStream()
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setPreviewUrl(null)
    setRecordedBlob(null)
    setElapsed(0)
    setPromptIndex(0)
    setError('')
    setPhase('idle')
    // A discarded take must never come back: drop the stash
    // so the next mount does not restore it as a preview.
    void (async () => {
      try {
        const { data } = await supabase.auth.getUser()
        if (data.user) await clearPendingVideo(data.user.id)
      } catch {
        // Nothing to clean up.
      }
    })()
  }

  async function startCamera() {
    setError('')
    setPhase('starting')
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setError(
        'Your browser cannot access a camera. Upload a video file instead.',
      )
      setPhase('idle')
      return
    }
    if (typeof MediaRecorder === 'undefined') {
      setError(
        'Your browser cannot record video. Upload a video file instead.',
      )
      setPhase('idle')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      })
      streamRef.current = stream
      setPhase('preview')
      // Attach after render: the <video> element exists once the
      // phase flips to preview.
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          void videoRef.current.play().catch(() => undefined)
        }
      }, 0)
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError(
          'Camera access was blocked. Allow camera access in your browser settings, or upload a video file instead.',
        )
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        setError(
          'No camera was found on this device. Upload a video file instead.',
        )
      } else {
        setError(
          'The camera could not be started. Try again, or upload a video file instead.',
        )
      }
      setPhase('idle')
    }
  }

  function startRecording() {
    const stream = streamRef.current
    if (!stream) {
      setError('Start the camera first.')
      return
    }
    chunksRef.current = []
    const mimeType = pickRecorderMimeType()
    let recorder: MediaRecorder
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream)
    } catch {
      setError(
        'Your browser cannot record video. Upload a video file instead.',
      )
      return
    }
    recorderRef.current = recorder
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data)
    }
    recorder.onstop = () => {
      const type = mimeType || 'video/webm'
      const blob = new Blob(chunksRef.current, { type })
      chunksRef.current = []
      stopStream()
      const url = URL.createObjectURL(blob)
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      setPreviewUrl(url)
      setRecordedBlob(blob)
      const name =
        type.includes('mp4')
          ? 'verification-video.mp4'
          : 'verification-video.webm'
      setRecordedName(name)
      setPhase('recorded')
      // Stash the recording on the device (unconfirmed): if
      // the page reloads before the driver taps "Use this
      // video", the take survives and comes back as a preview
      // instead of being lost. It is never uploaded on its
      // own — only the driver confirming it uploads it.
      void (async () => {
        try {
          const { data } = await supabase.auth.getUser()
          if (data.user) {
            await stashPendingVideo(data.user.id, blob, name, false)
          }
        } catch {
          // Stash unavailable — the recording still works for
          // this visit; only a reload before confirming loses it.
        }
      })()
    }
    recorder.start(250)
    setElapsed(0)
    setPromptIndex(0)
    setPhase('recording')
    // Advance the prompt every PROMPT_SECONDS, then stop. A
    // one-second ticker drives the progress indicator.
    for (let i = 1; i < PROMPTS.length; i++) {
      timersRef.current.push(
        window.setTimeout(() => setPromptIndex(i), i * PROMPT_SECONDS * 1000),
      )
    }
    timersRef.current.push(
      window.setTimeout(() => {
        if (recorderRef.current?.state === 'recording') {
          recorderRef.current.stop()
        }
      }, TOTAL_SECONDS * 1000),
    )
    timersRef.current.push(
      window.setInterval(() => {
        setElapsed((prev) => Math.min(prev + 1, TOTAL_SECONDS))
      }, 1000),
    )
  }

  function stopRecordingEarly() {
    clearTimers()
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop()
    }
  }

  /** Upload one video blob and report its storage path to the
   *  parent. Used both by "Use this video" (camera recording)
   *  and by the file fallback, which uploads as soon as a file
   *  is chosen. On failure the blob is kept, so the driver can
   *  tap "Use this video" to retry. */
  async function uploadBlob(blob: Blob, name: string) {
    setError('')
    setUploadingFile(true)
    try {
      const path = await uploadKycVideo(blob, name)
      setSavedPath(path)
      setRecordedBlob(null)
      onVideoReady(path)
    } catch (err) {
      // Read the message through errorMessage(): storage / API
      // failures can arrive as plain objects, not Error instances.
      setError(errorMessage(err) ?? 'Upload failed. Try again.')
    } finally {
      setUploadingFile(false)
    }
  }

  async function uploadRecorded() {
    if (!recordedBlob) return
    await uploadBlob(recordedBlob, recordedName)
  }

  async function onFileChosen(file: File | undefined) {
    if (!file) return
    setError('')
    if (
      !ALLOWED_KYC_VIDEO_TYPES.includes(
        file.type as (typeof ALLOWED_KYC_VIDEO_TYPES)[number],
      )
    ) {
      setError(
        'That video format is not accepted. Upload an MP4 or WebM video.',
      )
      return
    }
    if (file.size > MAX_KYC_VIDEO_SIZE) {
      setError(
        'That video is larger than 50 MB. Upload a smaller file.',
      )
      return
    }
    const url = URL.createObjectURL(file)
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setPreviewUrl(url)
    setRecordedBlob(file)
    setRecordedName(file.name)
    setPhase('recorded')
    // A chosen file uploads straight away — picking it is the
    // driver's choice, and the preview stays so they can check
    // it and replace it. (Before this, the file only previewed
    // and the driver had to find "Use this video" before the
    // submit would accept it.)
    await uploadBlob(file, file.name)
  }

  const progress = Math.round((elapsed / TOTAL_SECONDS) * 100)

  return (
    <div>
      <p className="page-intro">
        A member of our team watches your video to confirm it is you
        and that you turned your head as asked. No automatic face
        matching is used.
      </p>

      {savedPath && phase !== 'recording' && (
        <p className="status-approved">
          Video uploaded. You can record or upload a new one to replace it.
        </p>
      )}

      {error && <p className="error">{error}</p>}

      {(phase === 'preview' || phase === 'recording') && (
        <div style={{ margin: '12px 0' }}>
          <video
            ref={videoRef}
            muted
            playsInline
            aria-label="Camera preview"
            style={{
              width: '100%',
              maxWidth: 480,
              borderRadius: 12,
              background: '#000',
            }}
          />
        </div>
      )}

      {phase === 'recording' && (
        <>
          <p
            aria-live="polite"
            style={{ fontSize: 20, fontWeight: 600, margin: '8px 0' }}
          >
            {PROMPTS[promptIndex]}
          </p>
          <p className="offer-meta">
            Step {promptIndex + 1} of {PROMPTS.length} • {elapsed}s of about{' '}
            {TOTAL_SECONDS}s
          </p>
          <div
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            style={{
              height: 8,
              background: '#dde4e9',
              borderRadius: 4,
              overflow: 'hidden',
              margin: '8px 0 16px',
            }}
          >
            <span
              style={{
                display: 'block',
                height: '100%',
                width: `${progress}%`,
                background: 'var(--blue)',
              }}
            />
          </div>
          <PillButton type="button" variant="ghost" onClick={stopRecordingEarly}>
            Stop recording
          </PillButton>
        </>
      )}

      {phase === 'preview' && (
        <div className="onboarding-actions">
          <PillButton
            type="button"
            variant="ghost"
            onClick={() => {
              stopStream()
              setPhase('idle')
            }}
          >
            Cancel
          </PillButton>
          <PillButton type="button" onClick={startRecording} disabled={disabled}>
            Start recording
          </PillButton>
        </div>
      )}

      {phase === 'recorded' && previewUrl && (
        <>
          <div style={{ margin: '12px 0' }}>
            <video
              src={previewUrl}
              controls
              playsInline
              style={{
                width: '100%',
                maxWidth: 480,
                borderRadius: 12,
                background: '#000',
              }}
            >
              Your browser cannot play this video.
            </video>
          </div>
          <p className="offer-meta">
            Check the video shows you looking straight, then left,
            then right. If it does not, record or upload it again.
          </p>
          <div className="onboarding-actions">
            <PillButton
              type="button"
              variant="ghost"
              onClick={resetCapture}
              disabled={uploadingFile}
            >
              Record again
            </PillButton>
            {/* Only a camera recording waits for "Use this video":
                a chosen file uploads as soon as it is picked, so
                there is nothing left to upload for it. The button
                stays for a failed auto-upload, so the driver can
                retry from the kept file. */}
            {recordedBlob && (
              <PillButton
                type="button"
                onClick={() => void uploadRecorded()}
                disabled={disabled || uploadingFile}
              >
                {uploadingFile ? (
                  <>
                    <LoadingScreen size="sm" /> Uploading…
                  </>
                ) : (
                  'Use this video'
                )}
              </PillButton>
            )}
          </div>
        </>
      )}

      {(phase === 'idle' || phase === 'starting' || phase === 'recorded') && (
        <div style={{ marginTop: 16 }}>
          {phase === 'idle' && (
            <PillButton
              type="button"
              onClick={() => void startCamera()}
              disabled={disabled}
            >
              Record a video with my camera
            </PillButton>
          )}
          <p className="offer-meta">
            Or upload a video file (MP4 or WebM, up to 50 MB). It
            uploads as soon as you choose it. The video must show
            you looking straight at the camera, then turning your
            head to the left, then to the right.
          </p>
          <label className="file-input-label">
            {uploadingFile ? (
              <>
                <LoadingScreen size="sm" /> Uploading…
              </>
            ) : (
              'Choose a video file'
            )}
            <input
              type="file"
              accept="video/mp4,video/webm,.mp4,.webm"
              disabled={disabled || uploadingFile}
              onChange={(e) => {
                void onFileChosen(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          {phase === 'starting' && (
            <p className="empty"><LoadingScreen size="sm" /></p>
          )}
        </div>
      )}
    </div>
  )
}
