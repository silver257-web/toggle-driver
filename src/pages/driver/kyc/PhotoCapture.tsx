// In-page document camera (2026-12-11, Ann's request).
//
// On low-memory Android phones, opening the system file picker or
// camera app backgrounds the browser tab and the OS kills it —
// the page reloads and the picked document is lost, so uploads
// never land. The fix is to never leave the page: snap the
// document with an in-page camera (getUserMedia, the same tech
// the selfie video already uses), preview it, and hand the photo
// to the normal upload pipeline.
//
// Platform rule (Ann, 2026-12-11): Android drivers snap only;
// iPhone (and desktop) drivers can upload a file or snap. If an
// Android browser has no in-page camera at all, the upload button
// stays as a fallback so nobody is fully blocked.

import { useCallback, useEffect, useRef, useState } from 'react'
import LoadingScreen from '../../../components/LoadingScreen'

/** True on Android phones/tablets. */
export function isAndroidDevice(): boolean {
  return /Android/i.test(navigator.userAgent)
}

/** True when this browser can open an in-page camera. */
export function hasInPageCamera(): boolean {
  return Boolean(navigator.mediaDevices?.getUserMedia)
}

/**
 * Android + in-page camera available: document uploads are
 * snap-only, because the system picker gets the tab killed on
 * low-memory Android phones.
 */
export function snapOnlyUploads(): boolean {
  return isAndroidDevice() && hasInPageCamera()
}

type CapturePhase = 'starting' | 'live' | 'preview' | 'error'

interface PhotoCaptureProps {
  /** Heading shown over the camera, e.g. the document name. */
  title: string
  /** Called with the snapped photo when the driver accepts it. */
  onCapture: (file: File) => void
  onCancel: () => void
}

const MAX_CAPTURE_DIMENSION = 1600

export default function PhotoCapture({
  title,
  onCapture,
  onCancel,
}: PhotoCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  const [phase, setPhase] = useState<CapturePhase>('starting')
  const [error, setError] = useState('')
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [capturedFile, setCapturedFile] = useState<File | null>(null)
  const [capturing, setCapturing] = useState(false)

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }, [])

  const clearPreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    setPreviewUrl(null)
    setCapturedFile(null)
  }, [])

  // Open the rear camera when the capture screen mounts; always
  // stop it again on the way out — a live camera must never be
  // left running after the driver leaves.
  useEffect(() => {
    let cancelled = false
    async function start() {
      try {
        let stream: MediaStream
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1440 },
            },
            audio: false,
          })
        } catch {
          // No rear camera matching those wishes — take any camera.
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          })
        }
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => undefined)
        }
        setPhase('live')
      } catch (err) {
        if (cancelled) return
        const name = err instanceof DOMException ? err.name : ''
        setError(
          name === 'NotAllowedError'
            ? 'Camera access was blocked. Allow camera access for this site in your browser settings, then try again.'
            : 'We could not open your camera. Check that no other app is using it, then try again.',
        )
        setPhase('error')
      }
    }
    void start()
    return () => {
      cancelled = true
      stopStream()
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = null
      }
    }
  }, [stopStream])

  /** Snap one frame: ImageCapture where available (full photo
   *  straight from the camera, no canvas), canvas otherwise. */
  async function snap() {
    const stream = streamRef.current
    const video = videoRef.current
    if (!stream || capturing) return
    setCapturing(true)
    setError('')
    try {
      let blob: Blob | null = null
      let width = 0
      let height = 0
      const track = stream.getVideoTracks()[0]
      const ImageCaptureCtor = (
        window as unknown as {
          ImageCapture?: new (track: MediaStreamTrack) => {
            takePhoto: () => Promise<Blob>
          }
        }
      ).ImageCapture
      if (track && ImageCaptureCtor) {
        try {
          blob = await new ImageCaptureCtor(track).takePhoto()
        } catch {
          blob = null
        }
      }
      if (!blob && video && video.videoWidth > 0) {
        width = video.videoWidth
        height = video.videoHeight
        const scale = Math.min(
          1,
          MAX_CAPTURE_DIMENSION / Math.max(width, height),
        )
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(width * scale))
        canvas.height = Math.max(1, Math.round(height * scale))
        const context = canvas.getContext('2d')
        if (context) {
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
          width = canvas.width
          height = canvas.height
          blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, 'image/jpeg', 0.85),
          )
        }
      }
      if (!blob) {
        setError('The photo did not capture. Please try again.')
        return
      }
      // Blank-capture guard: a real document photo is tens of KB;
      // a blank/monochrome frame compresses to almost nothing.
      // Never upload a blank image — ask for a retake instead.
      const blankLimit =
        width && height ? width * height * 0.01 : 25 * 1024
      if (blob.size < blankLimit) {
        setError(
          'That photo came out blank. Move into better light and try again.',
        )
        return
      }
      const type = blob.type || 'image/jpeg'
      const ext = type === 'image/png' ? 'png' : 'jpg'
      const file = new File([blob], `document-photo.${ext}`, { type })
      clearPreview()
      const url = URL.createObjectURL(blob)
      previewUrlRef.current = url
      setPreviewUrl(url)
      setCapturedFile(file)
      setPhase('preview')
    } finally {
      setCapturing(false)
    }
  }

  function retake() {
    clearPreview()
    setError('')
    setPhase(streamRef.current ? 'live' : 'error')
    void videoRef.current?.play().catch(() => undefined)
  }

  function usePhoto() {
    if (!capturedFile) return
    stopStream()
    onCapture(capturedFile)
  }

  function cancel() {
    stopStream()
    onCancel()
  }

  return (
    <div className="kyc-capture-overlay" role="dialog" aria-label={title}>
      <div className="kyc-capture-box">
        <h2 className="kyc-capture-title">{title}</h2>
        <p className="kyc-capture-hint">
          {phase === 'preview'
            ? 'Check the photo is clear and readable.'
            : 'Fit the whole document in the frame, in good light.'}
        </p>

        <div className="kyc-capture-frame">
          {phase === 'starting' && <LoadingScreen size="sm" />}
          {/* The video stays mounted (hidden during preview) so
              retake returns to the live stream without reopening
              the camera. */}
          {phase !== 'error' && (
            <video
              ref={videoRef}
              className="kyc-capture-video"
              style={phase === 'preview' ? { display: 'none' } : undefined}
              playsInline
              muted
              autoPlay
            />
          )}
          {phase === 'preview' && previewUrl && (
            <img
              className="kyc-capture-video"
              src={previewUrl}
              alt="Your document photo"
            />
          )}
        </div>

        {error && <p className="kyc-error">{error}</p>}

        <div className="kyc-capture-actions">
          {phase === 'preview' ? (
            <>
              <button
                type="button"
                className="kyc-btn-grey"
                onClick={retake}
              >
                Retake
              </button>
              <button type="button" className="kyc-btn" onClick={usePhoto}>
                Use this photo
              </button>
            </>
          ) : phase === 'error' ? (
            <button type="button" className="kyc-btn-grey" onClick={cancel}>
              Close
            </button>
          ) : (
            <>
              <button
                type="button"
                className="kyc-btn-grey"
                onClick={cancel}
              >
                Cancel
              </button>
              <button
                type="button"
                className="kyc-btn"
                disabled={phase !== 'live' || capturing}
                onClick={() => void snap()}
              >
                {capturing ? 'Snapping…' : 'Snap photo'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
