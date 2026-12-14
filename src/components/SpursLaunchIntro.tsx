import React, { useEffect, useRef, useState } from 'react';
import { SpursCrestLogo } from './SpursCrestLogo';

export interface SpursLaunchIntroProps {
  audioEnabled?: boolean;
  onComplete: () => void;
}

function playPowerfulArenaLaunchSound(
  audioCtxRef: React.MutableRefObject<AudioContext | null>,
  impactImmediately = false
): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return Promise.resolve(false);

    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;

    const triggerNodes = () => {
      const now = ctx.currentTime;

      // Master compressor to give maximum arena punch without digital clipping
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, now);
      compressor.knee.setValueAtTime(12, now);
      compressor.ratio.setValueAtTime(6, now);
      compressor.attack.setValueAtTime(0.005, now);
      compressor.release.setValueAtTime(0.25, now);
      compressor.connect(ctx.destination);

      const impactOffset = impactImmediately ? 0.02 : 1.48;

      if (!impactImmediately) {
        // 1. Deep Abyss Approach Sub-Riser (builds tension as tiny logo rushes toward screen)
        const riserOsc = ctx.createOscillator();
        const riserGain = ctx.createGain();
        riserOsc.type = 'sawtooth';
        riserOsc.frequency.setValueAtTime(36, now);
        riserOsc.frequency.exponentialRampToValueAtTime(112, now + impactOffset);

        const riserFilter = ctx.createBiquadFilter();
        riserFilter.type = 'lowpass';
        riserFilter.frequency.setValueAtTime(90, now);
        riserFilter.frequency.exponentialRampToValueAtTime(620, now + impactOffset);

        riserGain.gain.setValueAtTime(0.001, now);
        riserGain.gain.exponentialRampToValueAtTime(0.22, now + impactOffset * 0.85);
        riserGain.gain.exponentialRampToValueAtTime(0.001, now + impactOffset + 0.08);

        riserOsc.connect(riserFilter);
        riserFilter.connect(riserGain);
        riserGain.connect(compressor);
        riserOsc.start(now);
        riserOsc.stop(now + impactOffset + 0.12);

        // 2. Filtered Noise Wind / Abyss Whoosh Sweep
        const noiseLen = Math.floor(ctx.sampleRate * (impactOffset + 0.15));
        const noiseBuffer = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < noiseLen; i++) {
          data[i] = Math.random() * 2 - 1;
        }
        const noiseSrc = ctx.createBufferSource();
        noiseSrc.buffer = noiseBuffer;

        const noiseFilter = ctx.createBiquadFilter();
        noiseFilter.type = 'bandpass';
        noiseFilter.Q.setValueAtTime(1.8, now);
        noiseFilter.frequency.setValueAtTime(140, now);
        noiseFilter.frequency.exponentialRampToValueAtTime(1600, now + impactOffset);

        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.001, now);
        noiseGain.gain.exponentialRampToValueAtTime(0.18, now + impactOffset * 0.9);
        noiseGain.gain.exponentialRampToValueAtTime(0.001, now + impactOffset + 0.12);

        noiseSrc.connect(noiseFilter);
        noiseFilter.connect(noiseGain);
        noiseGain.connect(compressor);
        noiseSrc.start(now);
        noiseSrc.stop(now + impactOffset + 0.15);
      }

      // 3. Massive Enlarged-Logo Sub-Bass Drop & Arena Impact
      const impactStart = now + impactOffset;

      const subDrop = ctx.createOscillator();
      const subGain = ctx.createGain();
      subDrop.type = 'sine';
      subDrop.frequency.setValueAtTime(118, impactStart);
      subDrop.frequency.exponentialRampToValueAtTime(32, impactStart + 1.25);

      subGain.gain.setValueAtTime(0.001, impactStart);
      subGain.gain.linearRampToValueAtTime(0.65, impactStart + 0.025);
      subGain.gain.exponentialRampToValueAtTime(0.001, impactStart + 1.4);

      subDrop.connect(subGain);
      subGain.connect(compressor);
      subDrop.start(impactStart);
      subDrop.stop(impactStart + 1.45);

      // Sharp punch transient
      const punchOsc = ctx.createOscillator();
      const punchGain = ctx.createGain();
      punchOsc.type = 'triangle';
      punchOsc.frequency.setValueAtTime(210, impactStart);
      punchOsc.frequency.exponentialRampToValueAtTime(44, impactStart + 0.11);
      punchGain.gain.setValueAtTime(0.42, impactStart);
      punchGain.gain.exponentialRampToValueAtTime(0.001, impactStart + 0.13);
      punchOsc.connect(punchGain);
      punchGain.connect(compressor);
      punchOsc.start(impactStart);
      punchOsc.stop(impactStart + 0.15);

      // 4. Powerful Stadium Brass Fifth Power Chord (C2 + G2 + C3 + G3)
      const chordFreqs = [65.41, 98.0, 130.81, 196.0];
      const brassFilter = ctx.createBiquadFilter();
      brassFilter.type = 'lowpass';
      brassFilter.frequency.setValueAtTime(2100, impactStart);
      brassFilter.frequency.exponentialRampToValueAtTime(380, impactStart + 1.55);
      brassFilter.connect(compressor);

      chordFreqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(freq, impactStart);
        gain.gain.setValueAtTime(0.001, impactStart);
        gain.gain.linearRampToValueAtTime(idx < 2 ? 0.14 : 0.09, impactStart + 0.045);
        gain.gain.exponentialRampToValueAtTime(0.0008, impactStart + 1.6);
        osc.connect(gain);
        gain.connect(brassFilter);
        osc.start(impactStart);
        osc.stop(impactStart + 1.65);
      });
    };

    if (ctx.state === 'suspended') {
      return ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') {
            triggerNodes();
            return true;
          }
          return false;
        })
        .catch(() => false);
    }

    triggerNodes();
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

export function SpursLaunchIntro({ audioEnabled = true, onComplete }: SpursLaunchIntroProps) {
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const audioCtxRef = useRef<AudioContext | null>(null);
  const soundPlayedRef = useRef<boolean>(false);
  const [fadingOut, setFadingOut] = useState<boolean>(false);
  const [needsAudioGesture, setNeedsAudioGesture] = useState<boolean>(false);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (audioEnabled && !soundPlayedRef.current) {
      void playPowerfulArenaLaunchSound(audioCtxRef, prefersReducedMotion).then((played) => {
        if (played) {
          soundPlayedRef.current = true;
          setNeedsAudioGesture(false);
        } else {
          setNeedsAudioGesture(true);
        }
      });
    }

    const totalMs = prefersReducedMotion ? 1100 : 3250;
    const fadeStartMs = prefersReducedMotion ? 700 : 2580;

    const fadeTimer = window.setTimeout(() => setFadingOut(true), fadeStartMs);
    const doneTimer = window.setTimeout(() => onCompleteRef.current(), totalMs);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [audioEnabled]);

  useEffect(() => {
    if (!needsAudioGesture || !audioEnabled) return;

    const unlockSound = () => {
      if (soundPlayedRef.current) return;
      void playPowerfulArenaLaunchSound(audioCtxRef, true).then((played) => {
        if (played) {
          soundPlayedRef.current = true;
          setNeedsAudioGesture(false);
        }
      });
    };

    window.addEventListener('pointerdown', unlockSound, { once: true, passive: true });
    window.addEventListener('keydown', unlockSound, { once: true });

    return () => {
      window.removeEventListener('pointerdown', unlockSound);
      window.removeEventListener('keydown', unlockSound);
    };
  }, [needsAudioGesture, audioEnabled]);

  return (
    <div
      aria-label="San Antonio Spurs Launch Intro"
      className={`fixed inset-0 z-[95] bg-black flex items-center justify-center overflow-hidden select-none transition-opacity duration-700 ease-out ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Only the Spurs Fiesta 3-Stripe Crest emerging from the pure black abyss */}
      <div className="animate-spurs-abyss-zoom flex items-center justify-center">
        <SpursCrestLogo
          sizeClass="w-64 h-64 sm:w-80 sm:h-80"
          theme="FIESTA_CLASSIC"
          animatedSheen={false}
          ariaLabel="San Antonio Spurs Crest with Fiesta Stripe"
        />
      </div>

      {needsAudioGesture && !fadingOut && (
        <span className="absolute bottom-6 left-1/2 -translate-x-1/2 text-[10px] font-bold tracking-[0.26em] uppercase text-white/45 pointer-events-none whitespace-nowrap">
          Tap anywhere for launch audio
        </span>
      )}
    </div>
  );
}
