# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **IT staff** (Root and Admin roles): register devices, approve and reject requests, hand devices over, take them back, send them for repair, scrap them, run offboarding, manage the employee directory and staff accounts, read reports and the audit log.
- **Employees**: ask for a device (laptop, phone, monitor and accessories), follow their requests, see what they hold, give it back. They sign in with an emailed one-time link, or use the public request form.
- Anyone may use any device: phone, tablet or desktop. Every screen, staff screens included, must be fully usable on all three (confirmed by the user).

## Product Purpose

An IT asset register and loan workflow for one company: every unit is known, every request is handled, every handover and return is recorded in a tamper-evident audit log. Success is an IT team that always knows who holds what, and employees who get equipment without chasing anyone.

## Operating Context

- Self-hosted (Docker: Postgres, API, nginx web). Served on the company network; today at http://inventory.nexus.com on one laptop.
- Live updates over server-sent events; email notifications (sign-in links, approvals, handovers, due reminders).
- Data volumes: about 100 to 1,000,000 requests; lists are paged, filtered and searched; bulk actions on many rows at once.
- Time zone Asia/Kolkata by default.

## Capabilities and Constraints

- Screens: public request form and request tracking; employee portal (sign-in link, my requests, my devices); staff sign-in, sign-up, password reset, change password; dashboard with charts; inventory with filters, CSV/PDF import and export, unit profile, accessories; request queue; loans; history; scrap; revisions (proposed edits); offboarding checklists; employees directory; users; activity (audit) log.
- Every existing feature, route and API call stays. The redesign changes presentation only.
- Stack: React, Vite, Tailwind CSS, Recharts. Content Security Policy: self-hosted fonts and scripts only (no CDNs).
- Light and dark themes, user toggle (confirmed).

## Brand Commitments

- Name: Nexus Inventory. No logo, colour or font is binding; the visual identity is free to replace (confirmed).

## Evidence on Hand

- Starter data: 3 people (Root Priya Sharma, Admin Rohit Verma, employee Ananya Iyer), 113 devices across 10 categories, real loan history. No customer testimonials or metrics exist; none may be invented.

## Product Principles

1. Who holds what, at a glance: state (available, on loan, in repair, scrapped, overdue) must read instantly on every screen.
2. Every action is accountable: confirmations, reasons and history are part of the flow, not hidden.
3. Works on whatever device is in hand: no screen is desktop-only.
4. Plain words: sentence case, no jargon.

## Accessibility & Inclusion

- WCAG 2.1 AA contrast in both themes; full keyboard use; touch targets at least 44 px on touch devices.
