import Link from "next/link";

/** The tabs at the top of the home page and the character library: Stories | Characters. */
export default function LibraryTabs({ current }: { current: "stories" | "characters" }) {
  return (
    <nav className="story-tabs library-tabs" aria-label="Library">
      <Link href="/" aria-current={current === "stories" ? "page" : undefined}>
        Stories
      </Link>
      <Link href="/shared" aria-current={current === "characters" ? "page" : undefined}>
        Characters
      </Link>
    </nav>
  );
}
