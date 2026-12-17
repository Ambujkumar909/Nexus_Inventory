import { useEffect, useState } from 'react';
import { ASSET_CATEGORIES, RequestStatus } from '@nexus/shared/browser';
import { goHash } from '../state/useHash';
import { StatusBadge } from '../ui/bits';
import { Icons } from '../ui/icons';

const signIn = () => goHash('/sign-in');

// The journey of one request, played on a loop: sent, approved, on the desk.
const STAGES = [
  { icon: Icons.Clipboard, label: 'Sent', status: RequestStatus.PENDING, caption: 'You ask for a laptop and say why' },
  { icon: Icons.Check, label: 'Approved', status: RequestStatus.APPROVED, caption: 'IT checks it and approves it' },
  { icon: Icons.Laptop, label: 'On your desk', status: RequestStatus.ASSIGNED, caption: 'It is handed over, tagged NX-LAP-0012' },
];
const STEP_MS = 2200;

/** Moves through the stages and holds the last one a beat; stays on the last stage when motion is reduced. */
function useStage() {
  const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [tick, setTick] = useState(reduce ? 2 : 0);
  useEffect(() => {
    if (reduce) return;
    const t = window.setInterval(() => setTick((n) => (n + 1) % 4), STEP_MS);
    return () => window.clearInterval(t);
  }, [reduce]);
  return Math.min(tick, 2);
}

function Journey() {
  const stage = useStage();
  const now = STAGES[stage]!;
  return (
    <figure className="rounded-2xl bg-white/[0.06] ring-1 ring-white/15 p-5 sm:p-7 backdrop-blur-sm" aria-label="How a request reaches your desk">
      <div className="rounded-xl bg-surface text-ink shadow-xl ring-1 ring-black/5 px-4 sm:px-5 py-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold truncate">Apple MacBook Pro 14</p>
          <p className="text-xs text-ink-3 mt-0.5">Laptop, to keep</p>
          <p className="mt-2 flex flex-wrap gap-1.5">
            <span className="tag">REQ-000214</span>
            <span className={`tag transition-opacity duration-500 ${stage === 2 ? 'opacity-100' : 'opacity-0'}`}>NX-LAP-0012</span>
          </p>
        </div>
        <span key={now.status} className="animate-fadeIn shrink-0">
          <StatusBadge status={now.status} />
        </span>
      </div>

      <div className="relative h-10 mt-8 sm:mt-10" aria-hidden="true">
        <span className="absolute top-[19px] left-[16.66%] right-[16.66%] h-0.5 rounded-full bg-white/15" />
        <span
          className="absolute top-[19px] left-[16.66%] right-[16.66%] h-0.5 rounded-full bg-brand-glow origin-left transition-transform duration-700 ease-out"
          style={{ transform: `scaleX(${stage / 2})` }}
        />
        {/* The device travels along the track: the layer is the track's width, so 50% is one stage. */}
        <span className="absolute inset-x-[16.66%] top-0 h-10 pointer-events-none">
          <span className="relative block h-10 transition-transform duration-700 ease-out" style={{ transform: `translateX(${stage * 50}%)` }}>
            <span className="absolute -left-5 w-10 h-10 rounded-full bg-brand-glow/20 animate-ping-soft" />
          </span>
        </span>
      </div>
      <ol className="relative -mt-10 grid grid-cols-3">
        {STAGES.map((s, i) => {
          const Icon = s.icon;
          const reached = i <= stage;
          return (
            <li key={s.label} className="flex flex-col items-center text-center min-w-0">
              <span
                className={`relative w-10 h-10 rounded-full inline-flex items-center justify-center ring-1 transition-colors duration-500 ${
                  reached ? 'bg-brand-glow text-brand-deep ring-brand-glow' : 'bg-brand-deep text-white/60 ring-white/20'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
              </span>
              <span className={`mt-3 text-xs sm:text-sm font-medium transition-colors duration-500 ${reached ? 'text-white' : 'text-white/70'}`}>{s.label}</span>
            </li>
          );
        })}
      </ol>
      <figcaption key={now.caption} className="mt-7 sm:mt-8 text-center text-[15px] text-white/80 animate-fadeIn" aria-live="off">
        {now.caption}
      </figcaption>
    </figure>
  );
}

const STEPS = [
  { n: '01', title: 'Sign in', text: 'Use your work email and password. Admins and Roots use their staff password.' },
  { n: '02', title: 'Ask for a device', text: 'Pick the type, say why, and choose to keep it, borrow it or replace one.' },
  { n: '03', title: 'Follow it to your desk', text: 'See it move from sent to approved to handed over, with the asset tag.' },
];

function Brand() {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <span className="w-9 h-9 rounded-lg bg-white/10 ring-1 ring-white/20 inline-flex items-center justify-center shrink-0">
        <Icons.Laptop className="w-[18px] h-[18px] text-brand-glow" />
      </span>
      <span className="text-sm sm:text-[15px] font-semibold whitespace-nowrap">Nexus Inventory</span>
    </div>
  );
}

/** The front door: what the service is, and the two ways in. Everything else is behind sign-in. */
export function Home() {
  return (
    <div className="min-h-dvh bg-canvas flex flex-col">
      <section className="relative overflow-hidden bg-brand-deep text-white">
        <div className="pointer-events-none absolute -right-40 -top-40 w-[560px] h-[560px] rounded-full border border-white/[0.07]" aria-hidden="true" />
        <div className="pointer-events-none absolute -right-16 -top-16 w-[320px] h-[320px] rounded-full border border-white/[0.07]" aria-hidden="true" />

        <header className="relative mx-auto max-w-6xl h-16 px-4 sm:px-6 flex items-center justify-between gap-2">
          <Brand />
        </header>

        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 pt-10 pb-16 sm:pt-16 sm:pb-24 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-6 min-w-0">
            <h1 className="text-[34px] leading-[42px] sm:text-[44px] sm:leading-[52px] font-semibold text-white [overflow-wrap:break-word]">
              Work devices, requested and tracked
            </h1>
            <p className="mt-4 max-w-lg text-base sm:text-lg leading-7 text-white/75">Ask IT for a laptop, phone or accessory, then follow it all the way to your desk.</p>
            <div className="mt-8">
              <button type="button" onClick={signIn} className="inline-flex items-center justify-center w-full sm:w-auto min-h-12 px-8 rounded-xl text-[15px] font-medium bg-white text-brand-deep hover:bg-brand-glow transition-colors duration-150">
                Sign in
              </button>
              <p className="mt-3 text-sm text-white/60">Employees and IT staff sign in here.</p>
            </div>
          </div>

          <div className="lg:col-span-6 min-w-0">
            <Journey />
          </div>
        </div>
      </section>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-14 sm:py-20 space-y-16 sm:space-y-20">
        <section aria-labelledby="how">
          <h2 id="how" className="text-2xl sm:text-[28px] sm:leading-9 font-semibold text-ink">How it works</h2>
          <ol className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
            {STEPS.map((s) => (
              <li key={s.n} className="bg-surface rounded-2xl border border-line shadow-sm p-6">
                <span className="font-mono text-sm text-accent-text">{s.n}</span>
                <h3 className="mt-3 text-lg font-semibold text-ink">{s.title}</h3>
                <p className="mt-2 text-[15px] leading-6 text-ink-2">{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="what" className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-4">
            <h2 id="what" className="text-2xl sm:text-[28px] sm:leading-9 font-semibold text-ink">What you can ask for</h2>
            <p className="mt-3 text-[15px] leading-6 text-ink-2">Every device IT keeps in stock, to keep, to borrow for a while, or to replace one that broke.</p>
          </div>
          <ul className="lg:col-span-8 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
            {ASSET_CATEGORIES.map((c) => (
              <li key={c} className="h-14 px-4 rounded-xl bg-surface border border-line flex items-center text-sm font-medium text-ink">
                {c}
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-6 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between text-sm text-ink-3">
          <p>Nexus Inventory, run by your IT team</p>
          <p>Devices stay with the IT team until they are handed over</p>
        </div>
      </footer>
    </div>
  );
}
