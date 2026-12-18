import { useEffect, useRef, useState } from 'react';

/** Adds the "in" class once an element scrolls into view — a lightweight,
 * dependency-free scroll-reveal for marketing pages (HypePage.tsx). Fires
 * once per element and disconnects, so it never fights scroll performance
 * on long pages. */
export function useReveal<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return [ref, visible];
}
