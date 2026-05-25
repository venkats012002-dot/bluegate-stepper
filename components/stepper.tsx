'use client';

import { useEffect, useState } from 'react';
import styles from './stepper.module.css';

const STEPS = [
  'Fetching repository',
  'Walking files',
  'Checking workspace tasks',
  'Checking package scripts',
  'Decoding suspicious strings',
  'Checking dependencies',
  'Matching known indicators',
  'Building report',
] as const;

export interface StepperProps {
  intervalMs?: number;
  loop?: boolean;
}

export function Stepper({ intervalMs = 1500, loop = true }: StepperProps) {
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setIdx(i => {
        const next = i + 1;
        if (next >= STEPS.length) return loop ? 0 : STEPS.length - 1;
        return next;
      });
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, loop]);

  return (
    <div
      style={{
        boxSizing: 'border-box',
        color: '#FFFFFF',
        fontFamily: 'var(--font-geist-mono), ui-monospace, monospace',
        fontSize: '20px',
        fontWeight: 500,
        lineHeight: '24px',
      }}
    >
      <span key={idx} className={styles.line}>{STEPS[idx]}</span>
    </div>
  );
}
