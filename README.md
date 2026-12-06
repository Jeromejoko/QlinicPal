# QlinicPal
AI native Clinic Management System for Africa

Bilingual (French/English) clinic management for private outpatient clinics: patients, visits,
billing, clinical records, laboratory, finance, inventory and reporting. Starting in Cameroon.

**Status:** Epic 01 in progress: sign-in, clinic creation and staff management work; other modules are coming.

## Documents
- [Product features, epics & roadmap](docs/01-Product-Features-and-Epics.md)
- [Software architecture](docs/02-Software-Architecture.md)
- [Database design](docs/03-Database-Design.md) (draft)
- [Roles and permissions](docs/04-Roles-and-Permissions.md)
- [Design system](docs/05-Design-System.md)
- [Tech debt and open items](docs/tech-debt.md)
- [Rules for AI coding agents](CLAUDE.md)
- [Connecting Supabase, GitHub and Vercel](docs/runbooks/supabase-setup.md)

## Getting started
Requires Node.js 22.

```bash
npm install
cp .env.example .env.local   # fill in your Supabase dev project values
npm run dev
```

## Checks
```bash
npm run lint && npm run typecheck && npm test && npm run build
npm run test:e2e
```

## Stack
React, TypeScript, Vite, Tailwind CSS, Supabase (PostgreSQL, Auth, Storage, Edge Functions),
Vitest and Playwright. See the architecture document for the reasoning.
