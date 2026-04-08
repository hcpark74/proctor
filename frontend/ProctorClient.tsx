import {
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
  Suspense,
  useCallback,
  useEffect,
  lazy,
  useMemo,
  useRef,
  useState,
} from "react";

const LOOK_AWAY_LIMIT_MS = 5_000;
const DETECTION_INTERVAL_MS = 150;
const FACE_CENTER_X_TOLERANCE = 0.12;
const FACE_CENTER_Y_TOLERANCE = 0.15;
const HEAD_YAW_TOLERANCE = 0.18;
const STORAGE_KEYS = {
  enrollmentHistory: "cloudproctor.enrollmentHistory",
  authenticationHistory: "cloudproctor.authenticationHistory",
  selectedEnrollmentHistoryId: "cloudproctor.selectedEnrollmentHistoryId",
  selectedAuthenticationHistoryId: "cloudproctor.selectedAuthenticationHistoryId",
  meetingId: "cloudproctor.meetingId",
  presetName: "cloudproctor.presetName",
} as const;
const MIN_PERSISTED_HISTORY_ITEMS = 1;
const MAX_HISTORY_ITEMS = 20;
const MODEL_ASSET_PATH =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

type ProctorState = "initializing" | "focused" | "warning" | "camera-error";

type LandmarkPoint = { x: number; y: number; z?: number };

type FaceLandmarkerResult = {
  faceLandmarks: LandmarkPoint[][];
};

type FaceLandmarkerInstance = {
  detectForVideo(video: HTMLVideoElement, now: number): FaceLandmarkerResult;
  close(): void;
};

type CaptureRecord = {
  image: string | null;
  label: string;
  capturedAt: string | null;
  detail: string;
  tone: "neutral" | "success" | "danger";
};

type CaptureHistoryItem = CaptureRecord & {
  id: string;
};

type CaptureSnapshot = {
  uploadImage: string;
  previewImage: string;
};

type RealtimeKitTokenPayload = {
  token?: string;
  participantId?: string;
  meetingId?: string;
  customParticipantId?: string;
  presetName?: string;
  error?: string;
};

const RealtimeKitBootstrap = lazy(() => import("./RealtimeKitBootstrap"));

function ProctorClient() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastSampleAtRef = useRef(0);
  const distractedSinceRef = useRef<number | null>(null);
  const alertOpenRef = useRef(false);
  const [faceLandmarker, setFaceLandmarker] = useState<FaceLandmarkerInstance | null>(null);
  const [proctorState, setProctorState] = useState<ProctorState>("initializing");
  const [statusText, setStatusText] = useState("Loading camera and vision model...");
  const [warningCount, setWarningCount] = useState(0);
  const [studentId, setStudentId] = useState("demo-student");
  const [enrollmentStatus, setEnrollmentStatus] = useState("Not enrolled");
  const [isEnrolling, setIsEnrolling] = useState(false);
  const [authenticationStatus, setAuthenticationStatus] = useState("Not verified");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [enrollmentCapture, setEnrollmentCapture] = useState<CaptureRecord>({
    image: null,
    label: "No enrollment capture yet",
    capturedAt: null,
    detail: "Waiting for enrollment",
    tone: "neutral",
  });
  const [authenticationCapture, setAuthenticationCapture] = useState<CaptureRecord>({
    image: null,
    label: "No verification capture yet",
    capturedAt: null,
    detail: "Waiting for verification",
    tone: "neutral",
  });
  const [enrollmentHistory, setEnrollmentHistory] = useState<CaptureHistoryItem[]>([]);
  const [authenticationHistory, setAuthenticationHistory] = useState<CaptureHistoryItem[]>([]);
  const [selectedEnrollmentHistoryId, setSelectedEnrollmentHistoryId] = useState<string | null>(null);
  const [selectedAuthenticationHistoryId, setSelectedAuthenticationHistoryId] = useState<string | null>(null);
  const [modalCapture, setModalCapture] = useState<CaptureRecord | null>(null);
  const [isRealtimeKitRequested, setIsRealtimeKitRequested] = useState(false);
  const [realtimeKitStatus, setRealtimeKitStatus] = useState("idle");
  const [meetingId, setMeetingId] = useState("cloudproctor-demo-room");
  const [presetName, setPresetName] = useState("default");
  const [realtimeKitParticipantId, setRealtimeKitParticipantId] = useState<string | null>(null);
  const [issuedRealtimeKitMeetingId, setIssuedRealtimeKitMeetingId] = useState<string | null>(null);

  const selectedEnrollmentCapture =
    enrollmentHistory.find((item) => item.id === selectedEnrollmentHistoryId) ?? enrollmentCapture;
  const selectedAuthenticationCapture =
    authenticationHistory.find((item) => item.id === selectedAuthenticationHistoryId) ?? authenticationCapture;
  const enrollmentHistoryStorageKb = useMemo(
    () => Math.round((new Blob([JSON.stringify(enrollmentHistory)]).size / 1024) * 10) / 10,
    [enrollmentHistory],
  );
  const authenticationHistoryStorageKb = useMemo(
    () => Math.round((new Blob([JSON.stringify(authenticationHistory)]).size / 1024) * 10) / 10,
    [authenticationHistory],
  );

  const clearEnrollmentHistory = useCallback(() => {
    setEnrollmentHistory([]);
    setSelectedEnrollmentHistoryId(null);
  }, []);

  const clearAuthenticationHistory = useCallback(() => {
    setAuthenticationHistory([]);
    setSelectedAuthenticationHistoryId(null);
  }, []);

  const withHistoryCap = useCallback(
    (items: CaptureHistoryItem[]) => items.slice(0, MAX_HISTORY_ITEMS),
    [],
  );

  const realtimeKitToken = useMemo(
    () => import.meta.env.VITE_REALTIMEKIT_AUTH_TOKEN as string | undefined,
    [],
  );
  const [issuedRealtimeKitToken, setIssuedRealtimeKitToken] = useState<string | null>(null);

  const handleEnableStreaming = useCallback(async () => {
    if (realtimeKitToken) {
      setIssuedRealtimeKitToken(realtimeKitToken);
      setIsRealtimeKitRequested(true);
      return;
    }

    setRealtimeKitStatus("requesting token");

    try {
      const response = await fetch("/api/realtimekit/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meetingId: meetingId.trim() || "cloudproctor-demo-room",
          customParticipantId: studentId.trim() || `student-${crypto.randomUUID()}`,
          name: studentId.trim() || "Demo Student",
          presetName: presetName.trim() || "default",
        }),
      });

      const payload = (await response.json()) as RealtimeKitTokenPayload;
      if (!response.ok || !payload.token) {
        throw new Error(payload.error ?? "Failed to fetch RealtimeKit token.");
      }

      setIssuedRealtimeKitToken(payload.token);
      setRealtimeKitParticipantId(payload.participantId ?? null);
      setIssuedRealtimeKitMeetingId(payload.meetingId ?? (meetingId.trim() || "cloudproctor-demo-room"));
      setIsRealtimeKitRequested(true);
    } catch (error) {
      console.error("Failed to request RealtimeKit token", error);
      setRealtimeKitStatus("token error");
      setRealtimeKitParticipantId(null);
      setIssuedRealtimeKitMeetingId(null);
    }
  }, [meetingId, presetName, realtimeKitToken, studentId]);

  const handleRealtimeKitStatusChange = useCallback((status: "initializing" | "initialized" | "error") => {
    setRealtimeKitStatus(status);
  }, []);

  const persistHistorySafely = useCallback(
    (
      storageKey: string,
      history: CaptureHistoryItem[],
      setHistory: Dispatch<SetStateAction<CaptureHistoryItem[]>>,
      selectedId: string | null,
      setSelectedId: Dispatch<SetStateAction<string | null>>,
      label: string,
    ) => {
      let nextHistory = history;

      while (nextHistory.length >= MIN_PERSISTED_HISTORY_ITEMS) {
        try {
          window.localStorage.setItem(storageKey, JSON.stringify(nextHistory));

          if (nextHistory.length !== history.length) {
            setHistory(nextHistory);
            if (selectedId && !nextHistory.some((item) => item.id === selectedId)) {
              setSelectedId(nextHistory[0]?.id ?? null);
            }
          }
          return;
        } catch (error) {
          if (nextHistory.length === MIN_PERSISTED_HISTORY_ITEMS) {
            console.error(`Failed to persist ${label}`, error);
            break;
          }

          nextHistory = nextHistory.slice(0, -1);
        }
      }

      try {
        window.localStorage.removeItem(storageKey);
      } catch (error) {
        console.error(`Failed to clear ${label} storage`, error);
      }
    },
    [],
  );

  const postViolationLog = useCallback(async (message: string) => {
    try {
      await fetch("/api/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: studentId,
          eventType: "gaze_warning",
          message,
          metadata: {
            source: "frontend",
            warningType: "off_center_gaze",
          },
        }),
      });
    } catch (error) {
      console.error("Failed to record proctoring log", error);
    }
  }, [studentId]);

  const captureFrame = useCallback((): CaptureSnapshot => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      throw new Error("Camera frame is not ready yet.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Canvas is unavailable in this browser.");
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const uploadImage = canvas.toDataURL("image/jpeg", 0.92);

    const previewCanvas = document.createElement("canvas");
    const previewMaxWidth = 480;
    const previewScale = Math.min(1, previewMaxWidth / canvas.width);
    previewCanvas.width = Math.max(1, Math.round(canvas.width * previewScale));
    previewCanvas.height = Math.max(1, Math.round(canvas.height * previewScale));

    const previewContext = previewCanvas.getContext("2d");
    if (!previewContext) {
      throw new Error("Preview canvas is unavailable in this browser.");
    }

    previewContext.drawImage(canvas, 0, 0, previewCanvas.width, previewCanvas.height);
    const previewImage = previewCanvas.toDataURL("image/jpeg", 0.72);

    previewCanvas.remove();
    canvas.remove();
    return { uploadImage, previewImage };
  }, []);

  const handleEnroll = useCallback(async () => {
    if (!studentId.trim()) {
      setEnrollmentStatus("Student ID is required.");
      return;
    }

    setIsEnrolling(true);
    setEnrollmentStatus("Capturing frame...");
    let snapshot: CaptureSnapshot | null = null;

    try {
      snapshot = captureFrame();
      setEnrollmentCapture({
        image: snapshot.previewImage,
        label: `Enrollment capture for ${studentId.trim()}`,
        capturedAt: new Date().toLocaleString(),
        detail: "Submitting enrollment...",
        tone: "neutral",
      });
      const response = await fetch("/api/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: studentId.trim(),
          imageBase64: snapshot.uploadImage,
          examSessionId: "demo-exam-session",
          metadata: {
            source: "frontend.capture",
          },
        }),
      });

      const payload = (await response.json()) as {
        vectorId?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "Enrollment failed.");
      }

      setEnrollmentCapture((current) => ({
        ...current,
        detail: `Stored as ${payload.vectorId ?? `user:${studentId.trim()}`}`,
        tone: "success",
      }));
      const historyItem = {
        id: crypto.randomUUID(),
        image: snapshot.previewImage,
        label: `Enrollment capture for ${studentId.trim()}`,
        capturedAt: new Date().toLocaleString(),
        detail: `Stored as ${payload.vectorId ?? `user:${studentId.trim()}`}`,
        tone: "success" as const,
      };
      setSelectedEnrollmentHistoryId(historyItem.id);
      setEnrollmentHistory((current) => withHistoryCap([historyItem, ...current]));
      setEnrollmentStatus(`Enrolled successfully as ${payload.vectorId ?? studentId}.`);
    } catch (error) {
      console.error("Enrollment failed", error);
      setEnrollmentCapture((current) => ({
        ...current,
        detail: error instanceof Error ? error.message : "Enrollment failed.",
        tone: "danger",
      }));
      const historyItem = {
        id: crypto.randomUUID(),
        image: snapshot?.previewImage ?? null,
        label: `Enrollment capture for ${studentId.trim()}`,
        capturedAt: new Date().toLocaleString(),
        detail: error instanceof Error ? error.message : "Enrollment failed.",
        tone: "danger" as const,
      };
      setSelectedEnrollmentHistoryId(historyItem.id);
      setEnrollmentHistory((current) => withHistoryCap([historyItem, ...current]));
      setEnrollmentStatus(error instanceof Error ? error.message : "Enrollment failed.");
    } finally {
      setIsEnrolling(false);
    }
  }, [captureFrame, studentId]);

  const handleAuthenticate = useCallback(async () => {
    if (!studentId.trim()) {
      setAuthenticationStatus("Student ID is required.");
      return;
    }

    setIsAuthenticating(true);
    setAuthenticationStatus("Capturing frame...");
    let snapshot: CaptureSnapshot | null = null;

    try {
      snapshot = captureFrame();
      setAuthenticationCapture({
        image: snapshot.previewImage,
        label: `Verification capture for ${studentId.trim()}`,
        capturedAt: new Date().toLocaleString(),
        detail: "Submitting verification...",
        tone: "neutral",
      });
      const response = await fetch("/api/authenticate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: studentId.trim(),
          imageBase64: snapshot.uploadImage,
        }),
      });

      const payload = (await response.json()) as {
        authenticated?: boolean;
        similarity?: number;
        threshold?: number;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "Authentication failed.");
      }

      const similarity = typeof payload.similarity === "number" ? payload.similarity.toFixed(3) : "n/a";
      const threshold = typeof payload.threshold === "number" ? payload.threshold.toFixed(3) : "n/a";
      const detail = payload.authenticated
        ? `Match ${similarity} vs threshold ${threshold}`
        : `No match: ${similarity} vs threshold ${threshold}`;
      const tone: CaptureRecord["tone"] = payload.authenticated ? "success" : "danger";

      setAuthenticationCapture((current) => ({
        ...current,
        detail,
        tone,
      }));
      const historyItem = {
        id: crypto.randomUUID(),
        image: snapshot.previewImage,
        label: `Verification capture for ${studentId.trim()}`,
        capturedAt: new Date().toLocaleString(),
        detail,
        tone,
      };
      setSelectedAuthenticationHistoryId(historyItem.id);
      setAuthenticationHistory((current) => withHistoryCap([historyItem, ...current]));
      setAuthenticationStatus(
        payload.authenticated
          ? `Verified. Similarity ${similarity} >= threshold ${threshold}.`
          : `Rejected. Similarity ${similarity} < threshold ${threshold}.`,
      );
    } catch (error) {
      console.error("Authentication failed", error);
      setAuthenticationCapture((current) => ({
        ...current,
        detail: error instanceof Error ? error.message : "Authentication failed.",
        tone: "danger",
      }));
      const historyItem = {
        id: crypto.randomUUID(),
        image: snapshot?.previewImage ?? null,
        label: `Verification capture for ${studentId.trim()}`,
        capturedAt: new Date().toLocaleString(),
        detail: error instanceof Error ? error.message : "Authentication failed.",
        tone: "danger" as const,
      };
      setSelectedAuthenticationHistoryId(historyItem.id);
      setAuthenticationHistory((current) => withHistoryCap([historyItem, ...current]));
      setAuthenticationStatus(error instanceof Error ? error.message : "Authentication failed.");
    } finally {
      setIsAuthenticating(false);
    }
  }, [captureFrame, studentId]);

  useEffect(() => {
    if (isRealtimeKitRequested && !issuedRealtimeKitToken && !realtimeKitToken) {
      setRealtimeKitStatus("token required");
    }
  }, [isRealtimeKitRequested, issuedRealtimeKitToken, realtimeKitToken]);

  useEffect(() => {
    let cancelled = false;

    const startCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: "user",
          },
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      } catch (error) {
        console.error("Unable to access webcam", error);
        setProctorState("camera-error");
        setStatusText("Camera permission failed. Please allow webcam access.");
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadModel = async () => {
      const { FaceLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm",
      );
      const landmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: MODEL_ASSET_PATH,
        },
        numFaces: 1,
        outputFaceBlendshapes: false,
        runningMode: "VIDEO",
      });

      if (!cancelled) {
        setFaceLandmarker(landmarker as FaceLandmarkerInstance);
      } else {
        landmarker.close();
      }
    };

    void loadModel().catch((error) => {
      console.error("Failed to load FaceLandmarker", error);
      setStatusText("MediaPipe model failed to load.");
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const markDistracted = useCallback(
    (now: number, message: string) => {
      if (distractedSinceRef.current === null) {
        distractedSinceRef.current = now;
      }

      const elapsed = now - distractedSinceRef.current;
      const secondsRemaining = Math.max(0, Math.ceil((LOOK_AWAY_LIMIT_MS - elapsed) / 1000));
      setProctorState("warning");
      setStatusText(`${message} ${secondsRemaining}s remaining before alert.`);

      if (elapsed >= LOOK_AWAY_LIMIT_MS && !alertOpenRef.current) {
        alertOpenRef.current = true;
        setWarningCount((count) => count + 1);
        void postViolationLog("User did not look at the center of the screen for more than 5 seconds.");
        window.alert("Warning: keep your eyes on the center of the screen during the exam.");
      }
    },
    [postViolationLog],
  );

  const handleDetectionResult = useCallback(
    (result: FaceLandmarkerResult, now: number) => {
      const landmarks = result.faceLandmarks[0];
      if (!landmarks) {
        markDistracted(now, "Face not detected. Return to frame.");
        return;
      }

      const centered = isLookingAtCenter(landmarks as LandmarkPoint[]);
      if (centered) {
        distractedSinceRef.current = null;
        alertOpenRef.current = false;
        setProctorState("focused");
        setStatusText("Face detected and centered.");
        return;
      }

      markDistracted(now, "Please look at the center of the screen.");
    },
    [markDistracted],
  );

  useEffect(() => {
    if (!faceLandmarker || !videoRef.current) {
      return;
    }

    const tick = () => {
      const video = videoRef.current;
      if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        frameRef.current = window.requestAnimationFrame(tick);
        return;
      }

      const now = performance.now();
      if (now - lastSampleAtRef.current >= DETECTION_INTERVAL_MS) {
        lastSampleAtRef.current = now;
        const result = faceLandmarker.detectForVideo(video, now);
        handleDetectionResult(result, now);
      }

      frameRef.current = window.requestAnimationFrame(tick);
    };

    frameRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
      }
    };
  }, [faceLandmarker, handleDetectionResult]);

  useEffect(() => () => faceLandmarker?.close(), [faceLandmarker]);

  useEffect(() => {
    try {
      const savedEnrollmentHistory = window.localStorage.getItem(STORAGE_KEYS.enrollmentHistory);
      const savedAuthenticationHistory = window.localStorage.getItem(STORAGE_KEYS.authenticationHistory);
      const savedEnrollmentSelection = window.localStorage.getItem(STORAGE_KEYS.selectedEnrollmentHistoryId);
      const savedAuthenticationSelection = window.localStorage.getItem(STORAGE_KEYS.selectedAuthenticationHistoryId);
      const savedMeetingId = window.localStorage.getItem(STORAGE_KEYS.meetingId);
      const savedPresetName = window.localStorage.getItem(STORAGE_KEYS.presetName);

      if (savedEnrollmentHistory) {
        setEnrollmentHistory(withHistoryCap(JSON.parse(savedEnrollmentHistory) as CaptureHistoryItem[]));
      }

      if (savedAuthenticationHistory) {
        setAuthenticationHistory(withHistoryCap(JSON.parse(savedAuthenticationHistory) as CaptureHistoryItem[]));
      }

      if (savedEnrollmentSelection) {
        setSelectedEnrollmentHistoryId(savedEnrollmentSelection);
      }

      if (savedAuthenticationSelection) {
        setSelectedAuthenticationHistoryId(savedAuthenticationSelection);
      }

      if (savedMeetingId) {
        setMeetingId(savedMeetingId);
      }

      if (savedPresetName) {
        setPresetName(savedPresetName);
      }
    } catch (error) {
      console.error("Failed to restore capture history from localStorage", error);
    }
  }, [withHistoryCap]);

  useEffect(() => {
    persistHistorySafely(
      STORAGE_KEYS.enrollmentHistory,
      enrollmentHistory,
      setEnrollmentHistory,
      selectedEnrollmentHistoryId,
      setSelectedEnrollmentHistoryId,
      "enrollment history",
    );
  }, [enrollmentHistory, persistHistorySafely, selectedEnrollmentHistoryId]);

  useEffect(() => {
    persistHistorySafely(
      STORAGE_KEYS.authenticationHistory,
      authenticationHistory,
      setAuthenticationHistory,
      selectedAuthenticationHistoryId,
      setSelectedAuthenticationHistoryId,
      "authentication history",
    );
  }, [authenticationHistory, persistHistorySafely, selectedAuthenticationHistoryId]);

  useEffect(() => {
    try {
      if (selectedEnrollmentHistoryId) {
        window.localStorage.setItem(STORAGE_KEYS.selectedEnrollmentHistoryId, selectedEnrollmentHistoryId);
      } else {
        window.localStorage.removeItem(STORAGE_KEYS.selectedEnrollmentHistoryId);
      }
    } catch (error) {
      console.error("Failed to persist selected enrollment history item", error);
    }
  }, [selectedEnrollmentHistoryId]);

  useEffect(() => {
    try {
      if (selectedAuthenticationHistoryId) {
        window.localStorage.setItem(STORAGE_KEYS.selectedAuthenticationHistoryId, selectedAuthenticationHistoryId);
      } else {
        window.localStorage.removeItem(STORAGE_KEYS.selectedAuthenticationHistoryId);
      }
    } catch (error) {
      console.error("Failed to persist selected authentication history item", error);
    }
  }, [selectedAuthenticationHistoryId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.meetingId, meetingId);
    } catch (error) {
      console.error("Failed to persist meeting ID", error);
    }
  }, [meetingId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.presetName, presetName);
    } catch (error) {
      console.error("Failed to persist preset name", error);
    }
  }, [presetName]);

  useEffect(() => {
    if (!modalCapture) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModalCapture(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [modalCapture]);

  return (
      <main style={styles.shell}>
        <section style={styles.panel}>
          <div style={styles.headerRow}>
            <div>
              <h1 style={styles.title}>CloudProctor</h1>
              <p style={styles.subtitle}>Realtime webcam proctoring with MediaPipe and Cloudflare.</p>
            </div>
            <div style={badgeForState(proctorState)}>{proctorState}</div>
          </div>

          <div style={styles.videoFrame}>
            <video ref={videoRef} autoPlay muted playsInline style={styles.video} />
            <div style={styles.crosshair} />
          </div>

          <div style={styles.controlsRow}>
            <label style={styles.inputGroup}>
              <span style={styles.metricLabel}>Student ID</span>
              <input
                value={studentId}
                onChange={(event) => setStudentId(event.target.value)}
                placeholder="student-001"
                style={styles.input}
              />
            </label>
            <label style={styles.inputGroup}>
              <span style={styles.metricLabel}>Meeting ID</span>
              <input
                value={meetingId}
                onChange={(event) => setMeetingId(event.target.value)}
                placeholder="cloudproctor-demo-room"
                style={styles.input}
              />
            </label>
            <label style={styles.inputGroup}>
              <span style={styles.metricLabel}>Preset</span>
              <input
                value={presetName}
                onChange={(event) => setPresetName(event.target.value)}
                placeholder="default"
                style={styles.input}
              />
            </label>
            <button type="button" onClick={handleEnroll} disabled={isEnrolling} style={styles.button}>
              {isEnrolling ? "Enrolling..." : "Capture & Enroll"}
            </button>
            <button
              type="button"
              onClick={handleAuthenticate}
              disabled={isAuthenticating}
              style={styles.secondaryButton}
            >
              {isAuthenticating ? "Verifying..." : "Capture & Verify"}
            </button>
            <button
              type="button"
              onClick={handleEnableStreaming}
              disabled={isRealtimeKitRequested || realtimeKitStatus === "initializing"}
              style={styles.tertiaryButton}
            >
              {realtimeKitStatus === "initializing"
                ? "Preparing Stream..."
                : isRealtimeKitRequested
                  ? "Streaming Ready"
                  : "Enable Streaming"}
            </button>
          </div>

          <div style={styles.previewGrid}>
            <button
              type="button"
              onClick={() => selectedEnrollmentCapture.image && setModalCapture(selectedEnrollmentCapture)}
              style={previewCardButtonStyle(selectedEnrollmentCapture.tone, Boolean(selectedEnrollmentCapture.image))}
            >
              <div style={styles.previewHeader}>
                <div style={styles.previewMeta}>
                  <span style={styles.metricLabel}>Enrollment Capture</span>
                  <strong>{selectedEnrollmentCapture.label}</strong>
                  <span style={styles.previewDetail}>{selectedEnrollmentCapture.detail}</span>
                </div>
                <span style={styles.previewTimestamp}>{selectedEnrollmentCapture.capturedAt ?? "No timestamp yet"}</span>
              </div>
              {selectedEnrollmentCapture.image ? (
                <img src={selectedEnrollmentCapture.image} alt={selectedEnrollmentCapture.label} style={styles.previewImage} />
              ) : (
                <div style={styles.previewPlaceholder}>Capture & Enroll to preview the registered snapshot.</div>
              )}
            </button>

            <button
              type="button"
              onClick={() => selectedAuthenticationCapture.image && setModalCapture(selectedAuthenticationCapture)}
              style={previewCardButtonStyle(selectedAuthenticationCapture.tone, Boolean(selectedAuthenticationCapture.image))}
            >
              <div style={styles.previewHeader}>
                <div style={styles.previewMeta}>
                  <span style={styles.metricLabel}>Verification Capture</span>
                  <strong>{selectedAuthenticationCapture.label}</strong>
                  <span style={styles.previewDetail}>{selectedAuthenticationCapture.detail}</span>
                </div>
                <span style={styles.previewTimestamp}>{selectedAuthenticationCapture.capturedAt ?? "No timestamp yet"}</span>
              </div>
              {selectedAuthenticationCapture.image ? (
                <img
                  src={selectedAuthenticationCapture.image}
                  alt={selectedAuthenticationCapture.label}
                  style={styles.previewImage}
                />
              ) : (
                <div style={styles.previewPlaceholder}>Capture & Verify to preview the authentication snapshot.</div>
              )}
            </button>
          </div>

          <div style={styles.historyGrid}>
            <section style={styles.historyCard}>
              <div style={styles.historyHeader}>
                <div style={styles.previewMeta}>
                  <span style={styles.metricLabel}>Enrollment History</span>
                  <strong>{enrollmentHistory.length} captures</strong>
                  <span style={styles.previewDetail}>{enrollmentHistoryStorageKb} KB stored</span>
                </div>
                <button
                  type="button"
                  onClick={clearEnrollmentHistory}
                  disabled={enrollmentHistory.length === 0}
                  style={styles.ghostButton}
                >
                  Clear
                </button>
              </div>
              <div style={styles.historyList}>
                {enrollmentHistory.length > 0 ? (
                  enrollmentHistory.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedEnrollmentHistoryId(item.id)}
                      style={historyItemStyle(item.tone, item.id === selectedEnrollmentHistoryId)}
                    >
                      <div style={styles.historyText}>
                        <strong>{item.label}</strong>
                        <span style={styles.previewDetail}>{item.detail}</span>
                        <span style={styles.previewTimestamp}>{item.capturedAt ?? "No timestamp"}</span>
                      </div>
                    </button>
                  ))
                ) : (
                  <div style={styles.previewPlaceholder}>No enrollment captures recorded yet.</div>
                )}
              </div>
            </section>

            <section style={styles.historyCard}>
              <div style={styles.historyHeader}>
                <div style={styles.previewMeta}>
                  <span style={styles.metricLabel}>Verification History</span>
                  <strong>{authenticationHistory.length} captures</strong>
                  <span style={styles.previewDetail}>{authenticationHistoryStorageKb} KB stored</span>
                </div>
                <button
                  type="button"
                  onClick={clearAuthenticationHistory}
                  disabled={authenticationHistory.length === 0}
                  style={styles.ghostButton}
                >
                  Clear
                </button>
              </div>
              <div style={styles.historyList}>
                {authenticationHistory.length > 0 ? (
                  authenticationHistory.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedAuthenticationHistoryId(item.id)}
                      style={historyItemStyle(item.tone, item.id === selectedAuthenticationHistoryId)}
                    >
                      <div style={styles.historyText}>
                        <strong>{item.label}</strong>
                        <span style={styles.previewDetail}>{item.detail}</span>
                        <span style={styles.previewTimestamp}>{item.capturedAt ?? "No timestamp"}</span>
                      </div>
                    </button>
                  ))
                ) : (
                  <div style={styles.previewPlaceholder}>No verification captures recorded yet.</div>
                )}
              </div>
            </section>
          </div>

          <div style={styles.metricsGrid}>
            <div style={styles.metricCard}>
              <span style={styles.metricLabel}>Status</span>
              <strong>{statusText}</strong>
            </div>
            <div style={styles.metricCard}>
              <span style={styles.metricLabel}>Warnings</span>
              <strong>{warningCount}</strong>
            </div>
            <div style={styles.metricCard}>
              <span style={styles.metricLabel}>RealtimeKit</span>
              <strong>{realtimeKitStatus}</strong>
              <span style={styles.previewDetail}>{issuedRealtimeKitMeetingId ?? (meetingId.trim() || "No meeting selected")}</span>
              <span style={styles.previewDetail}>{realtimeKitParticipantId ?? "No participant issued yet"}</span>
            </div>
            <div style={styles.metricCard}>
              <span style={styles.metricLabel}>Enrollment</span>
              <strong>{enrollmentStatus}</strong>
            </div>
            <div style={styles.metricCard}>
              <span style={styles.metricLabel}>Authentication</span>
              <strong>{authenticationStatus}</strong>
            </div>
          </div>
        </section>

        {modalCapture?.image ? (
          <div style={styles.modalOverlay} onClick={() => setModalCapture(null)} role="presentation">
            <div style={styles.modalCard} onClick={(event) => event.stopPropagation()}>
              <div style={styles.modalHeader}>
                <div style={styles.previewMeta}>
                  <span style={styles.metricLabel}>Expanded Capture</span>
                  <strong>{modalCapture.label}</strong>
                  <span style={styles.previewDetail}>{modalCapture.detail}</span>
                </div>
                <button type="button" onClick={() => setModalCapture(null)} style={styles.modalCloseButton}>
                  Close
                </button>
              </div>
              <span style={styles.previewTimestamp}>{modalCapture.capturedAt ?? "No timestamp yet"}</span>
              <img src={modalCapture.image} alt={modalCapture.label} style={styles.modalImage} />
            </div>
          </div>
        ) : null}
        {isRealtimeKitRequested && (issuedRealtimeKitToken || realtimeKitToken) ? (
          <Suspense fallback={null}>
            <RealtimeKitBootstrap
              authToken={issuedRealtimeKitToken ?? realtimeKitToken ?? ""}
              onStatusChange={handleRealtimeKitStatusChange}
            />
          </Suspense>
        ) : null}
      </main>
  );
}

function isLookingAtCenter(landmarks: LandmarkPoint[]) {
  const leftIris = landmarks[468] ?? landmarks[33];
  const rightIris = landmarks[473] ?? landmarks[263];
  const noseTip = landmarks[1];

  if (!leftIris || !rightIris || !noseTip) {
    return false;
  }

  const eyeMidX = (leftIris.x + rightIris.x) / 2;
  const eyeMidY = (leftIris.y + rightIris.y) / 2;
  const eyeDistance = Math.max(Math.abs(rightIris.x - leftIris.x), 0.001);
  const yawEstimate = (noseTip.x - eyeMidX) / eyeDistance;

  const centeredHorizontally = Math.abs(eyeMidX - 0.5) <= FACE_CENTER_X_TOLERANCE;
  const centeredVertically = Math.abs(eyeMidY - 0.45) <= FACE_CENTER_Y_TOLERANCE;
  const stableYaw = Math.abs(yawEstimate) <= HEAD_YAW_TOLERANCE;

  return centeredHorizontally && centeredVertically && stableYaw;
}

function badgeForState(state: ProctorState): CSSProperties {
  const palette: Record<ProctorState, { background: string; color: string }> = {
    initializing: { background: "#fff4cc", color: "#7a5800" },
    focused: { background: "#d7f7df", color: "#135c2a" },
    warning: { background: "#ffd9d6", color: "#8e1f13" },
    "camera-error": { background: "#ece9ff", color: "#4d2da1" },
  };

  return {
    borderRadius: 999,
    padding: "8px 12px",
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    ...palette[state],
  };
}

function previewCardStyle(tone: CaptureRecord["tone"]): CSSProperties {
  const palette: Record<CaptureRecord["tone"], CSSProperties> = {
    neutral: {
      background: "#f8fafc",
      border: "1px solid rgba(74, 85, 104, 0.1)",
      boxShadow: "none",
    },
    success: {
      background: "#f3fbf6",
      border: "1px solid rgba(34, 197, 94, 0.28)",
      boxShadow: "0 10px 30px rgba(34, 197, 94, 0.10)",
    },
    danger: {
      background: "#fff5f5",
      border: "1px solid rgba(239, 68, 68, 0.28)",
      boxShadow: "0 10px 30px rgba(239, 68, 68, 0.10)",
    },
  };

  return {
    ...styles.previewCard,
    ...palette[tone],
  };
}

function previewCardButtonStyle(tone: CaptureRecord["tone"], clickable: boolean): CSSProperties {
  return {
    ...previewCardStyle(tone),
    appearance: "none",
    width: "100%",
    textAlign: "left",
    cursor: clickable ? "zoom-in" : "default",
    borderTop: 0,
    borderRight: 0,
    borderBottom: 0,
    borderLeft: 0,
  };
}

function historyItemStyle(tone: CaptureRecord["tone"], selected = false): CSSProperties {
  const palette: Record<CaptureRecord["tone"], CSSProperties> = {
    neutral: {
      borderLeft: "4px solid #94a3b8",
      background: "#ffffff",
    },
    success: {
      borderLeft: "4px solid #22c55e",
      background: "#f3fbf6",
    },
    danger: {
      borderLeft: "4px solid #ef4444",
      background: "#fff5f5",
    },
  };

  return {
    appearance: "none",
    width: "100%",
    padding: 12,
    borderRadius: 12,
    textAlign: "left",
    cursor: "pointer",
    borderTop: 0,
    borderRight: 0,
    borderBottom: selected ? "2px solid rgba(15, 23, 42, 0.18)" : 0,
    outline: selected ? "2px solid rgba(14, 165, 233, 0.25)" : "none",
    ...palette[tone],
  };
}

const styles: Record<string, CSSProperties> = {
  shell: {
    minHeight: "100vh",
    padding: 24,
    display: "grid",
    placeItems: "center",
    background:
      "radial-gradient(circle at top, rgba(14,165,233,0.18), transparent 30%), linear-gradient(135deg, #f4efe6 0%, #e7eef6 100%)",
    fontFamily: '"IBM Plex Sans", "Segoe UI", sans-serif',
  },
  panel: {
    width: "min(960px, 100%)",
    padding: 24,
    borderRadius: 24,
    background: "rgba(255,255,255,0.82)",
    boxShadow: "0 30px 80px rgba(35, 43, 58, 0.14)",
    backdropFilter: "blur(14px)",
  },
  headerRow: {
    display: "flex",
    justifyContent: "space-between",
    gap: 16,
    alignItems: "flex-start",
    marginBottom: 20,
    flexWrap: "wrap",
  },
  title: {
    margin: 0,
    fontSize: "clamp(2rem, 3vw, 3rem)",
    lineHeight: 1,
  },
  subtitle: {
    margin: "8px 0 0",
    color: "#4f5c6d",
  },
  videoFrame: {
    position: "relative",
    overflow: "hidden",
    borderRadius: 20,
    border: "1px solid rgba(74, 85, 104, 0.12)",
    background: "#0e1726",
    aspectRatio: "16 / 9",
  },
  video: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    transform: "scaleX(-1)",
  },
  crosshair: {
    position: "absolute",
    top: "50%",
    left: "50%",
    width: 160,
    height: 160,
    transform: "translate(-50%, -50%)",
    border: "2px dashed rgba(255,255,255,0.75)",
    borderRadius: "50%",
    boxShadow: "0 0 0 9999px rgba(4, 7, 13, 0.1)",
    pointerEvents: "none",
  },
  metricsGrid: {
    marginTop: 20,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    gap: 12,
  },
  controlsRow: {
    marginTop: 16,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: 12,
    alignItems: "end",
  },
  previewCard: {
    padding: 16,
    borderRadius: 16,
    display: "grid",
    gap: 12,
  },
  previewGrid: {
    marginTop: 16,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: 12,
  },
  historyGrid: {
    marginTop: 16,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: 12,
  },
  historyCard: {
    padding: 16,
    borderRadius: 16,
    background: "#f8fafc",
    border: "1px solid rgba(74, 85, 104, 0.1)",
    display: "grid",
    gap: 12,
  },
  historyHeader: {
    display: "flex",
    justifyContent: "space-between",
    gap: 12,
    alignItems: "center",
    flexWrap: "wrap",
  },
  historyList: {
    display: "grid",
    gap: 10,
    maxHeight: 240,
    overflowY: "auto",
  },
  ghostButton: {
    border: "1px solid rgba(74, 85, 104, 0.16)",
    borderRadius: 10,
    padding: "8px 12px",
    background: "#ffffff",
    color: "#374151",
    font: "inherit",
    fontWeight: 600,
    cursor: "pointer",
  },
  historyText: {
    display: "grid",
    gap: 4,
  },
  modalOverlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(15, 23, 42, 0.72)",
    display: "grid",
    placeItems: "center",
    padding: 24,
    zIndex: 1000,
  },
  modalCard: {
    width: "min(960px, 100%)",
    maxHeight: "90vh",
    overflow: "auto",
    borderRadius: 24,
    background: "#ffffff",
    padding: 20,
    display: "grid",
    gap: 12,
    boxShadow: "0 40px 100px rgba(15, 23, 42, 0.35)",
  },
  modalHeader: {
    display: "flex",
    justifyContent: "space-between",
    gap: 12,
    alignItems: "flex-start",
    flexWrap: "wrap",
  },
  modalCloseButton: {
    border: "1px solid rgba(74, 85, 104, 0.18)",
    borderRadius: 12,
    padding: "10px 14px",
    background: "#ffffff",
    color: "#111827",
    font: "inherit",
    fontWeight: 700,
    cursor: "pointer",
  },
  modalImage: {
    width: "100%",
    maxHeight: "70vh",
    objectFit: "contain",
    borderRadius: 16,
    background: "#e5e7eb",
  },
  previewHeader: {
    display: "flex",
    justifyContent: "space-between",
    gap: 12,
    alignItems: "center",
    flexWrap: "wrap",
  },
  previewMeta: {
    display: "grid",
    gap: 4,
  },
  previewTimestamp: {
    color: "#6b7280",
    fontSize: 13,
  },
  previewDetail: {
    color: "#4b5563",
    fontSize: 13,
  },
  previewImage: {
    width: "100%",
    maxHeight: 240,
    objectFit: "cover",
    borderRadius: 14,
    border: "1px solid rgba(74, 85, 104, 0.12)",
    background: "#dbe4f0",
  },
  previewPlaceholder: {
    minHeight: 120,
    display: "grid",
    placeItems: "center",
    padding: 16,
    borderRadius: 14,
    border: "1px dashed rgba(74, 85, 104, 0.24)",
    color: "#6b7280",
    textAlign: "center",
    background: "rgba(255,255,255,0.75)",
  },
  inputGroup: {
    display: "grid",
    gap: 8,
  },
  input: {
    width: "100%",
    padding: "12px 14px",
    borderRadius: 12,
    border: "1px solid rgba(74, 85, 104, 0.2)",
    background: "#ffffff",
    color: "#111827",
    font: "inherit",
  },
  button: {
    border: 0,
    borderRadius: 12,
    padding: "12px 18px",
    background: "linear-gradient(135deg, #0f766e, #0ea5e9)",
    color: "#ffffff",
    font: "inherit",
    fontWeight: 700,
    cursor: "pointer",
    minHeight: 46,
    width: "100%",
  },
  secondaryButton: {
    border: "1px solid rgba(15, 118, 110, 0.2)",
    borderRadius: 12,
    padding: "12px 18px",
    background: "#effcf8",
    color: "#0f766e",
    font: "inherit",
    fontWeight: 700,
    cursor: "pointer",
    minHeight: 46,
    width: "100%",
  },
  tertiaryButton: {
    border: "1px solid rgba(14, 116, 144, 0.22)",
    borderRadius: 12,
    padding: "12px 18px",
    background: "#f0f9ff",
    color: "#0f4c5c",
    font: "inherit",
    fontWeight: 700,
    cursor: "pointer",
    minHeight: 46,
    width: "100%",
  },
  metricCard: {
    padding: 16,
    borderRadius: 16,
    background: "#f8fafc",
    border: "1px solid rgba(74, 85, 104, 0.1)",
    display: "grid",
    gap: 8,
  },
  metricLabel: {
    fontSize: 12,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: "#6b7280",
  },
};

export default ProctorClient;
