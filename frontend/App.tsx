import { Suspense, lazy } from "react";

const ProctorClient = lazy(() => import("./ProctorClient"));

const fallbackStyles = {
  shell: {
    minHeight: "100vh",
    display: "grid",
    placeItems: "center",
    padding: 24,
    background:
      "radial-gradient(circle at top, rgba(14,165,233,0.18), transparent 30%), linear-gradient(135deg, #f4efe6 0%, #e7eef6 100%)",
    fontFamily: '"IBM Plex Sans", "Segoe UI", sans-serif',
  },
  card: {
    width: "min(480px, 100%)",
    borderRadius: 24,
    padding: 24,
    background: "rgba(255,255,255,0.82)",
    boxShadow: "0 30px 80px rgba(35, 43, 58, 0.14)",
    backdropFilter: "blur(14px)",
    display: "grid",
    gap: 12,
  },
  label: {
    margin: 0,
    fontSize: 12,
    letterSpacing: "0.08em",
    textTransform: "uppercase" as const,
    color: "#0f766e",
  },
  title: {
    margin: 0,
    fontSize: "clamp(1.8rem, 3vw, 2.6rem)",
    lineHeight: 1.05,
    color: "#0f172a",
  },
  body: {
    margin: 0,
    color: "#475569",
  },
};

function App() {
  return (
    <Suspense
      fallback={
        <main style={fallbackStyles.shell}>
          <section style={fallbackStyles.card}>
            <p style={fallbackStyles.label}>Loading Proctor</p>
            <h1 style={fallbackStyles.title}>Preparing webcam, vision, and streaming modules...</h1>
            <p style={fallbackStyles.body}>Heavy client libraries are loaded on demand to keep the initial bundle smaller.</p>
          </section>
        </main>
      }
    >
      <ProctorClient />
    </Suspense>
  );
}

export default App;
