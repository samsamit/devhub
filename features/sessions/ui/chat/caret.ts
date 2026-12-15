// Where a character of a textarea's text sits on screen, for anchoring a menu
// at the / or @ being completed. A textarea doesn't say, so a hidden copy
// with the same box and type lays the text out and is measured.

const COPIED = [
  "boxSizing",
  "width",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "letterSpacing",
  "lineHeight",
  "textTransform",
  "textIndent",
  "tabSize",
  "wordSpacing",
] as const;

/** The top left of the character at `index`, in px from the textarea's top left as shown (its scroll applied). */
export function caretPoint(el: HTMLTextAreaElement, index: number): { left: number; top: number } {
  const style = getComputedStyle(el);
  const copy = document.createElement("div");
  for (const name of COPIED) copy.style[name] = style[name];
  Object.assign(copy.style, {
    position: "absolute",
    top: "0",
    left: "-9999px",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    overflow: "hidden",
    borderStyle: "solid",
  });
  copy.textContent = el.value.slice(0, index);
  const mark = document.createElement("span");
  mark.textContent = el.value.slice(index) || ".";
  copy.append(mark);
  document.body.append(copy);
  const point = { left: mark.offsetLeft - el.scrollLeft, top: mark.offsetTop - el.scrollTop };
  copy.remove();
  return point;
}
