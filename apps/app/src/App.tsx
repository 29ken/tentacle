import { useState, type ReactNode } from "react";
import { Tuner } from "./tuner/Tuner.tsx";
import { ScalePractice } from "./scales/ScalePractice.tsx";
import { ScorePractice } from "./components/ScorePractice.tsx";
import { ProCompare } from "./compare/ProCompare.tsx";
import { OmrWizard } from "./omr/OmrWizard.tsx";
import { LibrarySearch } from "./library/LibrarySearch.tsx";
import { useActiveScore, type ScoreMode } from "./library/useActiveScore.ts";
import type { LibraryScore } from "./api/client.ts";
import {
  PlayIcon,
  ScanIcon,
  ScoreIcon,
  SearchIcon,
  TargetIcon,
  TuneIcon,
} from "./ui/icons.tsx";

type Tab = "tuner" | "scales" | "score" | "pro" | "library" | "omr";

export function App() {
  const [tab, setTab] = useState<Tab>("tuner");
  const setActiveScore = useActiveScore((s) => s.setScore);

  // From the Library tab, "Play along" / "Score your playing" stashes the chosen
  // score (+ mode) and jumps to the Score tab, which reads it from the store.
  const handlePractice = (score: LibraryScore, mode: ScoreMode = "upload") => {
    setActiveScore(score, mode);
    setTab("score");
  };

  const TABS: { id: Tab; label: string; icon: ReactNode; node: ReactNode }[] = [
    { id: "tuner", label: "Tuner", icon: <TuneIcon />, node: <Tuner /> },
    { id: "scales", label: "Scales", icon: <TargetIcon />, node: <ScalePractice /> },
    { id: "score", label: "Score", icon: <ScoreIcon />, node: <ScorePractice /> },
    { id: "pro", label: "Pro", icon: <PlayIcon />, node: <ProCompare /> },
    { id: "library", label: "Library", icon: <SearchIcon />, node: <LibrarySearch onPractice={handlePractice} /> },
    { id: "omr", label: "OMR", icon: <ScanIcon />, node: <OmrWizard /> },
  ];
  const current = TABS.find((t) => t.id === tab)!;

  return (
    <>
      <header className="m3-top-app-bar">
        <span className="title">Tentacle</span>
        <span className="subtitle">strings karaoke</span>
      </header>

      <main>{current.node}</main>

      <nav className="m3-nav-bar" role="tablist" aria-label="Sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            className="m3-nav-item"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            <span className="indicator">{t.icon}</span>
            <span className="label">{t.label}</span>
          </button>
        ))}
      </nav>
    </>
  );
}
