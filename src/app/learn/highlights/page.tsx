import type { Metadata } from "next";
import Link from "next/link";
import { Highlighter, StickyNote } from "lucide-react";

import { WorkspacePage } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { EmptyState } from "@/components/shared/empty-state";
import { formatRelativeDate } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { getStudentHighlights } from "@/server/student-portal";
import { requireStudent } from "@/server/workspace";

export const metadata: Metadata = { title: "My highlights", robots: { index: false } };
export const dynamic = "force-dynamic";

// Same swatches as the study room (src/components/study/selection-toolbar.tsx), kept here because that file is a client module.
const SWATCH: Record<string, string> = { yellow: "#fde047", green: "#86efac", blue: "#93c5fd", pink: "#f9a8d4" };

const copy = {
  en: {
    title: "My highlights",
    lead: "Everything you highlighted or noted in the study room, grouped by course.",
    empty: "No highlights yet",
    emptyBody: "Select text in a lesson's study room and choose Highlight or Add note. It will appear here.",
    myCourses: "My courses",
    note: "Your note",
    open: "Open in study room",
    count: (n: number) => (n === 1 ? "1 highlight" : `${n} highlights`)
  },
  uz: {
    title: "Belgilarim",
    lead: "O'quv xonasida belgilagan yoki izoh yozgan barcha joylaringiz, kurslar bo'yicha.",
    empty: "Hali belgilar yo'q",
    emptyBody: "Darsning o'quv xonasida matnni tanlab, Belgilash yoki Izoh qo'shish ni bosing. U shu yerda chiqadi.",
    myCourses: "Kurslarim",
    note: "Izohingiz",
    open: "O'quv xonasida ochish",
    count: (n: number) => `${n} ta belgi`
  }
};

export default async function StudentHighlightsPage() {
  const user = await requireStudent("/learn/highlights");
  const [locale, highlights] = await Promise.all([getLocale(), getStudentHighlights(user.id)]);
  const t = copy[locale];

  const byCourse = new Map<string, { title: string; items: typeof highlights }>();
  for (const highlight of highlights) {
    const key = highlight.lesson.course.slug;
    const group = byCourse.get(key) ?? { title: highlight.lesson.course.title, items: [] };
    group.items.push(highlight);
    byCourse.set(key, group);
  }

  return (
    <WorkspaceShell workspace="student">
      <WorkspacePage width="narrow" className="flex flex-col gap-8">
        <PageHeader title={t.title} description={t.lead} />
        {highlights.length === 0 ? (
          <EmptyState icon={<Highlighter />} title={t.empty} description={t.emptyBody} actionLabel={t.myCourses} actionHref="/learn/courses" />
        ) : (
          [...byCourse.entries()].map(([slug, group]) => (
            <section key={slug} className="flex flex-col gap-3" aria-labelledby={`hl-${slug}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 id={`hl-${slug}`} className="section-title">
                  {group.title}
                </h2>
                <span className="text-xs text-muted-foreground">{t.count(group.items.length)}</span>
              </div>
              <ul className="flex flex-col gap-3">
                {group.items.map((item) => (
                  <li key={item.id} className="rounded-xl border border-border bg-card p-4">
                    <blockquote
                      className="line-clamp-6 border-l-4 pl-3 text-sm leading-6"
                      style={{ borderColor: SWATCH[item.color] ?? SWATCH.yellow }}
                    >
                      {item.quote}
                    </blockquote>
                    {item.note ? (
                      <p className="mt-3 flex gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
                        <StickyNote className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label={t.note} />
                        <span className="min-w-0 whitespace-pre-wrap">{item.note}</span>
                      </p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        {item.lesson.position}. {item.lesson.title} · {formatRelativeDate(item.updatedAt, locale)}
                      </span>
                      <Link
                        href={`/learn/courses/${slug}/lessons/${item.lesson.slug}/study?lang=${item.language}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {t.open}
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </WorkspacePage>
    </WorkspaceShell>
  );
}
