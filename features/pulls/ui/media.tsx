// An image, GIF or video in a PR's text (pr-media.md 6): read through pulls.media when it nears
// the view, an image fitting the pane's width that opens full size on a click, a video as a
// plain player (no autoplay, sound off). Sits inside a paragraph, so it's phrasing content.

import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@dev-hub/core/ui";
import { XIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { isLasting, mediaSource } from "../media-source.ts";
import { usePrMedia } from "./media-data.ts";
import { mediaHints } from "./media-text.ts";
import { usePrTarget } from "./writes.tsx";

/** Starts reading a little before it scrolls into view. */
function useNear(): [React.RefObject<HTMLSpanElement | null>, boolean] {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

const frame = "block max-w-full rounded-md border";

/**
 * What shows where the medium can't: its words and link (as before T-71), why, and Try again
 * when a second read may help. A player that follows its own link names no link again.
 */
function Fallback(props: {
  src: string;
  alt: string;
  why: string;
  link: boolean;
  retry?: () => void;
}) {
  return (
    <span className="my-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed px-2 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0">
        {props.link && (
          <>
            {props.alt || "Image or video"}:{" "}
            <a
              href={props.src}
              target="_blank"
              rel="noreferrer noopener"
              className="break-all text-foreground underline underline-offset-3 hover:text-muted-foreground"
            >
              open on GitHub
            </a>
            .{" "}
          </>
        )}
        {props.why}
      </span>
      {props.retry && !isLasting(props.why) && (
        <Button variant="outline" size="xs" onClick={props.retry}>
          Try again
        </Button>
      )}
    </span>
  );
}

function PrMedium({ src, alt, title }: { src: string; alt: string; title?: string }) {
  const target = usePrTarget();
  const [ref, near] = useNear();
  const media = usePrMedia(target?.repo ?? "", target?.number ?? 0, src, near && !!target);
  // The URL the browser couldn't show: a fresh read (a new URL) tries again.
  const [brokeOn, setBrokeOn] = useState<string>();
  const broken = media.state === "ready" && brokeOn === media.medium.url;
  // Inside a link (`[![shot](…)](https://…)`) the image is the link's: no button of its own.
  const [inLink, setInLink] = useState(false);
  useLayoutEffect(() => setInLink(!!ref.current?.closest("a")), [ref]);
  const { width, height, afterLink } = mediaHints(title);
  const name = alt || "Image";
  // GitHub's `width` (a retina screenshot halved, say) holds here too, never past the pane.
  const sized: CSSProperties | undefined = width ? { width } : undefined;
  const fallback = { src, alt, link: !afterLink && !inLink };
  let body: ReactNode;
  if (!target) body = <Fallback {...fallback} why="It shows on a PR's own page." />;
  else if (media.state === "error") {
    body = <Fallback {...fallback} why={media.message} retry={media.retry} />;
  } else if (broken) {
    body = <Fallback {...fallback} why="Your browser couldn't show it." />;
  } else if (media.state === "ready" && media.medium.video) {
    body = (
      // A plain player: no autoplay, sound off until the person turns it on.
      // oxlint-disable-next-line jsx-a11y/media-has-caption -- GitHub's videos carry no captions.
      <video
        src={media.medium.url}
        controls
        muted
        preload="metadata"
        playsInline
        aria-label={alt || "Video"}
        style={sized}
        className={`${frame} my-1 max-h-160 bg-muted`}
        onError={() => setBrokeOn(media.medium.url)}
      />
    );
  } else if (media.state === "ready" && inLink) {
    body = (
      <img
        src={media.medium.url}
        alt={alt}
        style={sized}
        className={`${frame} my-1 h-auto`}
        onError={() => setBrokeOn(media.medium.url)}
      />
    );
  } else if (media.state === "ready") {
    body = (
      <Dialog>
        <DialogTrigger asChild>
          <Button
            variant="ghost"
            className="my-1 block h-auto w-fit max-w-full cursor-zoom-in p-0 whitespace-normal hover:bg-transparent"
            aria-label={`${name}: open full size`}
          >
            <img
              src={media.medium.url}
              alt={alt}
              style={sized}
              className={`${frame} h-auto`}
              onError={() => setBrokeOn(media.medium.url)}
            />
          </Button>
        </DialogTrigger>
        <DialogContent
          showCloseButton={false}
          className="flex max-h-11/12 w-auto max-w-11/12 flex-col gap-2 overflow-hidden p-2 sm:max-w-11/12"
        >
          <div className="flex min-w-0 items-center gap-2 ps-1">
            <DialogTitle className="min-w-0 flex-1 truncate text-sm" title={alt || undefined}>
              {name}
            </DialogTitle>
            <DialogClose asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Close">
                <XIcon />
              </Button>
            </DialogClose>
          </div>
          <DialogDescription className="sr-only">The image at its full size.</DialogDescription>
          {/* The one scroller: an image larger than the window scrolls here, Close stays. */}
          <div className="min-h-0 overflow-auto rounded-md">
            <img src={media.medium.url} alt={alt} className="block max-w-none" />
          </div>
        </DialogContent>
      </Dialog>
    );
  } else {
    // Room kept for the medium when GitHub's tag gave its size, so nothing jumps.
    const box: CSSProperties | undefined =
      width && height ? { width, aspectRatio: `${width} / ${height}` } : sized;
    // (mediaHints keeps a hinted height within 4× the width; max-h-160 caps the rest.)
    body = (
      <span
        role="img"
        aria-label={`${name}, loading`}
        aria-busy
        style={box}
        className={`my-1 flex max-h-160 max-w-full animate-pulse items-center justify-center rounded-md bg-muted px-3 text-xs text-muted-foreground ${width && height ? "" : "h-40 w-full max-w-md"}`}
      >
        <span className="truncate">{alt}</span>
      </span>
    );
  }
  return (
    <span ref={ref} className="block min-w-0">
      {body}
    </span>
  );
}

/** Core Markdown's `media` slot for a PR's text: GitHub media it shows, else null (a link). */
export const prMedia = (src: string, alt: string, title?: string): ReactNode | null =>
  mediaSource(src, "") ? <PrMedium src={src} alt={alt} title={title} /> : null;
