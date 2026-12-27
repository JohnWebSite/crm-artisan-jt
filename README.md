# CRM Artisan

A full-stack CRM for tradespeople and small service businesses. It follows a client from the first call to the last invoice: contacts, scheduling, quotes, invoices, payments, and a client portal where the client signs a quote online.

![CRM Artisan dashboard](docs/dashboard.jpg)

## Live demo

Read-only access, sample data, no sign-up. The interface is in French.

- **CRM Artisan**: https://artisan.jonathantrabelsi.dev/?demo
- **CRM Formation** (the same codebase with another business profile): https://formation.jonathantrabelsi.dev/?demo

## Features

- Contacts with duplicate detection, configurable statuses, comments, reminders and full history
- Weekly schedule per technician, with time-slot conflict checks
- Quotes, change orders, invoices, credit notes, deposits, progress invoices and retention
- PDF generation and e-mail sending, kept in test mode until explicitly switched on
- Client portal: one personal link per quote, signature by finger or mouse, carried over to the PDF
- Dashboard and twelve-month reporting: revenue, quote conversion, payment delay, receivables
- Roles, teams and permissions stored in the database and enforced on the server; audit log of every change

## Tech stack

| Layer | Tools |
|---|---|
| Front end | React 19, React Router 7, Vite 6, hand-written CSS and SVG charts (no UI library) |
| Back end | Node.js 20, Express 5, mysql2, pdfkit, nodemailer, bcrypt |
| Database | MySQL 8, 28 tables, versioned SQL migrations |
| Deployment | nginx reverse proxy with HTTPS, pm2 |

## Architecture choices

1. **Entities are declared, not recoded.** Each entity is described once (fields, types, permissions) in `backend/src/core/entities.js`. Lists, filters, sorting, CSV export and forms are generated from that description.
2. **Business profiles.** A profile (`backend/src/profile.js`) renames vocabulary, adds entities and brings its own migrations and rules. CRM Formation is a profile of about 180 lines running on the unchanged core.
3. **One access rule, applied everywhere.** A single scope rule (own records, team, or all) filters lists, records, exports, comments and attachments on the server. The code never tests a role identifier.
4. **Money in cents, issued invoices are immutable.** Amounts are integers, VAT is computed per rate on the cumulative base, and an issued invoice can only be corrected by a credit note.
5. **Safe by default.** Hashed passwords, rate-limited logins, CSRF token on every write, and outgoing e-mail redirected to a test address until live mode is enabled.

## Getting started

Requirements: Node.js 20 and MySQL 8, with an empty database and a user allowed to use it.

```bash
cd backend
cp .env.example .env        # set DB_USER, DB_PASSWORD, DB_NAME and SESSION_SECRET
npm install
npm run migrate             # create or update the tables
npm run seed                # roles, statuses and the administrator account
npm run seed:demo           # optional: sample users and contacts
cd ../frontend && npm install && npm run build
cd ../backend && npm start  # http://127.0.0.1:4100
```

`npm run seed` prints the administrator password once. For front-end development with hot reload, run `npm run dev` in `frontend/`.

## Tests

```bash
cd backend && npm test
```

23 automated tests cover the core: list engine, permissions, money and VAT calculations, e-mail templates, signature parsing and business profiles. They need no database and run on every push through GitHub Actions.

## How it was built

I designed, specified and acceptance-tested this project, and developed it with an AI coding assistant ([Claude Code](https://claude.com/claude-code)) that I directed phase by phase: scoping, review, tests and deployment. The scoping document, with the business rules and the acceptance test plan, is on my portfolio: https://jonathantrabelsi.dev/scoping.html

## More

The detailed documentation is in French: [docs/README.fr.md](docs/README.fr.md).
