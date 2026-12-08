import { useEffect, useState } from 'react';

/**
 * Cronômetro da tomada. 1Hz na JS thread — irrelevante perto do encoder, e a
 * rolagem não depende disto (ela vive na UI thread).
 */
export function useElapsedSeconds(running: boolean): number {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!running) return;

    setElapsedSec(0);
    const startedAt = Date.now();
    const id = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);

    return () => clearInterval(id);
  }, [running]);

  return elapsedSec;
}
