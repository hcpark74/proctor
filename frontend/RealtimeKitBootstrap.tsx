import { useEffect } from "react";
import { RealtimeKitProvider, useRealtimeKitClient } from "@cloudflare/realtimekit-react";

type RealtimeKitBootstrapProps = {
  authToken: string;
  onStatusChange: (status: "initializing" | "initialized" | "error") => void;
};

function RealtimeKitBootstrapInner({ authToken, onStatusChange }: RealtimeKitBootstrapProps) {
  const [meeting, initMeeting] = useRealtimeKitClient();

  useEffect(() => {
    let cancelled = false;

    onStatusChange("initializing");

    void initMeeting({
      authToken,
      defaults: {
        audio: true,
        video: true,
        mediaConfiguration: {
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 15 },
          },
        },
      },
      modules: {
        devTools: {
          logs: true,
        },
      },
      onError: (error) => {
        console.error("RealtimeKit init error", error);
        if (!cancelled) {
          onStatusChange("error");
        }
      },
    })
      .then(() => {
        if (!cancelled) {
          onStatusChange("initialized");
        }
      })
      .catch((error) => {
        console.error("RealtimeKit init failed", error);
        if (!cancelled) {
          onStatusChange("error");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authToken, initMeeting, onStatusChange]);

  return <RealtimeKitProvider value={meeting}>{null}</RealtimeKitProvider>;
}

export default function RealtimeKitBootstrap(props: RealtimeKitBootstrapProps) {
  return <RealtimeKitBootstrapInner {...props} />;
}
