import { describe, expect, it } from "vite-plus/test";
import { checkImages, sortAttachments } from "../attachments.ts";

describe("checkImages", () => {
  const file = (name: string, type = "image/png", size = 1000) => ({ name, type, size });

  it("accepts images and says why the rest can't go", () => {
    const { accepted, problems } = checkImages(0, [
      file("a.png"),
      file("notes.txt", "text/plain"),
      file("huge.jpg", "image/jpeg", 6 * 1024 * 1024),
    ]);
    expect(accepted.map((f) => f.name)).toEqual(["a.png"]);
    expect(problems).toEqual([
      "notes.txt isn't a PNG, JPEG, GIF or WebP image.",
      "huge.jpg is larger than 5 MB.",
    ]);
  });

  it("stops at ten images per message", () => {
    const { accepted, problems } = checkImages(9, [file("a.png"), file("b.png"), file("c.png")]);
    expect(accepted).toHaveLength(1);
    expect(problems).toEqual(["At most 10 images go with one message."]);
  });
});

describe("sortAttachments", () => {
  const file = (name: string, type: string, mb: number) => ({ name, type, size: mb * 1024 * 1024 });
  const none = { images: 0, files: 0, fileBytes: 0 };

  it("keeps images inline and the rest as files, within the message's limits", () => {
    const sorted = sortAttachments(
      none,
      [
        file("a.png", "image/png", 1),
        file("big.png", "image/png", 6),
        file("empty.txt", "", 0),
        file("huge.json", "application/json", 11),
        file("one.pdf", "application/pdf", 9),
        file("two.zip", "application/zip", 9),
        file("three.csv", "text/csv", 9),
      ],
      { images: true, files: true },
    );
    expect(sorted.images.map((f) => f.name)).toEqual(["a.png"]);
    // An image too large to go inline goes as a copy.
    expect(sorted.files.map((f) => f.name)).toEqual(["big.png", "one.pdf", "two.zip"]);
    expect(sorted.problems).toEqual([
      "empty.txt is empty or a folder.",
      "huge.json is larger than 10 MB: put it in the project and mention it with @.",
      "three.csv would take this message's files over 25 MB: send it with the next message.",
    ]);
  });

  it("names what is left out past the 10th file", () => {
    const sorted = sortAttachments(
      { images: 0, files: 9, fileBytes: 0 },
      [file("a.md", "", 1), file("b.md", "", 1), file("c.md", "", 1)],
      { images: true, files: true },
    );
    expect(sorted.files.map((f) => f.name)).toEqual(["a.md"]);
    expect(sorted.problems).toEqual([
      "b.md and 1 more weren't added: at most 10 files go with one message.",
    ]);
  });
});
