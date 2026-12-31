import { Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { lazyReload } from "./utils/lazyReload";
import Sprite from "./components/Sprite/Sprite";
import { ErrorScreen, LoadingScreen, PageFailed } from "./components/PageScreens/PageScreens";
import Home from "./pages/Home";
import Login from "./pages/Login";
import Game from "./pages/Game"
import { usePlayer } from "./hooks/usePlayer";
import "./App.css";

const Settings = lazyReload(() => import("./pages/Settings"), PageFailed); // #169: the biggest page, off the first-paint chunk
const Stats = lazyReload(() => import("./pages/Stats/Stats"), PageFailed);

export default function App() {
  const { restoring, restoreFailed, retryRestore, skipRestore } = usePlayer();
  // A saved session is being restored (up to a cold API start), or could not be: Loading or Error on every page, never a page that thinks you are signed out.
  const gate = restoreFailed ? <ErrorScreen onRetry={retryRestore} onHome={skipRestore} /> : restoring ? <LoadingScreen /> : null;
  return (
    <div className="app-root">
      <Sprite />
      {gate ?? (
        <>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/game" element={<Game />} />
            <Route path="/settings" element={<Suspense fallback={<LoadingScreen />}><Settings /></Suspense>} />
            <Route path="/stats" element={<Suspense fallback={<LoadingScreen />}><Stats /></Suspense>} />
            <Route path="/login" element={<Login key="login" />} />
            <Route path="/signup" element={<Login key="signup" signup />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </>
      )}
    </div>
  );
}
