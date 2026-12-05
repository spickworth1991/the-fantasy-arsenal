"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Navbar from "../../components/Navbar";
import PropLabClient from "./PropLabClient";
import DfsLabClient from "./DfsLabClient";

const BackgroundParticles = dynamic(() => import("../../components/BackgroundParticles"), { ssr: false });
const modes = [["props", "Prop Tickets"], ["showdown", "Showdown Captain"], ["classic", "Classic Lineup"]];

export default function PropDfsHub() {
  const [mode, setMode] = useState("props");
  useEffect(() => { const next = new URLSearchParams(window.location.search).get("mode"); if (modes.some(([key]) => key === next)) setMode(next); }, []);
  const choose = (next) => { setMode(next); const url = new URL(window.location.href); next === "props" ? url.searchParams.delete("mode") : url.searchParams.set("mode", next); window.history.replaceState({}, "", url); };
  return <><div aria-hidden className="h-[35px]" /><Navbar pageTitle="Prop & DFS Lab" /><BackgroundParticles /><div aria-hidden className="h-[50px]" /><main className="mx-auto max-w-7xl px-4 pb-14"><nav className="sticky top-[56px] z-40 mb-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/90 p-1.5 shadow-xl backdrop-blur-xl">{modes.map(([key, label]) => <button type="button" key={key} onClick={() => choose(key)} className={`min-w-max flex-1 rounded-xl px-4 py-2.5 text-xs font-black transition ${mode === key ? "bg-cyan-300/12 text-cyan-50 shadow-inner" : "text-white/42 hover:text-white/70"}`}>{label}</button>)}</nav>{mode === "props" ? <PropLabClient embedded /> : <DfsLabClient format={mode} />}</main></>;
}

