/** Home (docs/feature-specs/09.15-home.md); downloaded with that page. */
export const homeEn = {
  "home.morning": "Good morning",
  "home.afternoon": "Good afternoon",
  "home.evening": "Good evening",
  "home.comma": ", ",
  "home.numbers": "Today in numbers",
  "home.more": "More",
  "home.followUps": "To follow up",
  "home.seeAll": "See all ({n})",
  "home.caughtUp": "You're all caught up.",
  "home.missed": "Missed appointment on {day}",
  "home.toBook": "Follow-up to book for {day}",
  "home.toBookNoDay": "Follow-up to book, no date yet",
  "home.book": "Book",
  "home.bookAgain": "Book again",
} as const;
export type HomeKey = keyof typeof homeEn;
