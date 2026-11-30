import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { getFx, onFxChange } from "../fx/settings";
import type { RollNotice } from "./notifier";
import { NotifyCard } from "./NotifyCard";
import { EMPTY_SIZE, fitSize, type Size } from "./popover";
import { NotificationQueue } from "./queue";

export type Source = (push: (r: RollNotice) => void) => () => void;

interface Props {
  source: Source;
  /** Sets the Owlbear popover size: the card's measured size, or 0×0 when idle. Omitted outside Owlbear. */
  resize?(size: Size): void;
}

/** One notification at a time, in arrival order; the popover is exactly the card, or 0×0. */
export function Overlay({ source, resize }: Props) {
  const [current, setCurrent] = useState<RollNotice | null>(null);
  const [pending, setPending] = useState(0);
  const [fx, setFx] = useState(getFx);
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<Size>(EMPTY_SIZE);

  const apply = (size: Size) => {
    if (size.width === last.current.width && size.height === last.current.height) return;
    last.current = size;
    resize?.(size);
  };

  const queue = useMemo(
    () =>
      new NotificationQueue<RollNotice>((c, p) => {
        if (!c) apply(EMPTY_SIZE); // shrink right away, not in an effect (throttled in a 0×0 frame)
        setCurrent(c);
        setPending(p);
      }),
    [],
  );

  // Grow to the card's real size as soon as it is in the DOM (layout effect: no wait for a painted
  // frame), and follow it if its size changes (e.g. the reveal).
  useLayoutEffect(() => {
    const card = root.current?.querySelector<HTMLElement>(".toast");
    if (!current || !card) return;
    const fit = () => apply(fitSize(card.getBoundingClientRect()));
    fit();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    ro?.observe(card);
    return () => ro?.disconnect();
  }, [current?.id]);

  useEffect(() => onFxChange(setFx), []);
  // Layout effect: subscribe immediately at load, even while the frame is 0×0 and not painting.
  useLayoutEffect(() => source((r) => queue.push(r)), []);

  return (
    <div class="overlay" ref={root}>
      {current && <NotifyCard key={current.id} notice={current} pending={pending} fx={fx} onFinished={() => queue.done(current.id)} />}
    </div>
  );
}
