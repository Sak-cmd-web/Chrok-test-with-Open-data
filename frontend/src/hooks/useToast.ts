import { useCallback, useEffect, useRef, useState } from 'react';

/** A short message pill that fades out by itself. */
export function useToast() {
  const [message, setMessage] = useState('');
  const [hidden, setHidden] = useState(true);
  const [visible, setVisible] = useState(false);
  const timers = useRef<number[]>([]);

  const show = useCallback((text: string) => {
    timers.current.forEach(clearTimeout);
    setMessage(text);
    setHidden(false);
    setVisible(true);
    timers.current = [
      window.setTimeout(() => {
        setVisible(false);
        timers.current.push(window.setTimeout(() => setHidden(true), 300));
      }, 1800),
    ];
  }, []);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return { message, hidden, visible, show };
}
