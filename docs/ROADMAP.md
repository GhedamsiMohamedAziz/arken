# ARKEN — Roadmap d'exécution

*Promue depuis le plan produit le 7 juillet 2026 · voir `docs/PRODUCT-STRATEGY.md` pour la vision complète.*
*Calibrage : ASAP, capacité variable (solo + agents IA par défaut). Efforts S/M/L.*

## Phase A — « Beta vendable » (~5 semaines) — EN COURS
*Objectif : on peut prendre l'argent de quelqu'un sans mentir.*

| # | Item | Fichiers/services | Effort | Statut |
|---|---|---|---|---|
| A0 | Baseline git + .gitignore (secrets exclus) + CI squelette | `.gitignore`, `.github/workflows/ci.yml` | S | ✅ fait |
| A1 | `requireRole(minRole)` + application sur toutes les mutations | `backend/src/middleware/auth.ts`, routes | M | 🔄 en cours |
| A2 | Modèle `Invitation` + service + page `/dashboard/team` | `schema.prisma`, `invitation.service.ts`, `team/page.tsx` | L | 🔄 en cours |
| A3 | Emails transactionnels (Resend + fallback dev) : reset password persisté, invitations | `email.service.ts`, `user.service.ts` | M | 🔄 en cours |
| A4 | Enforcement ON (prod par défaut) : `assertRunAllowed` partout, maxWorkspaces, maxSeats, remoteMcp, spend cap au niveau gateway | `billing/metering.ts`, `config.ts`, `llm/gateway.ts` | M | 🔄 en cours |
| A5 | Overview mission-control (1er écran réel) | `frontend/src/app/dashboard/page.tsx` | M | 🔄 en cours |
| A6 | Rebrand Acme→Arken (docs), Help corrigé, naming unifié | README, help, sidebar | S | 🔄 en cours |

**Acceptance** : un compte Free ne crée ni 2e workspace ni 2e run concurrent ; un MEMBER ne supprime pas un workspace ; reset password reçu < 30 s ; Overview réelle ; checkout Pro → quotas Pro immédiats.

## Phase B — « Fiable » (~7 semaines)
*Objectif : Arken survit à ses propres déploiements et connaît sa marge.*

| # | Item | Fichiers | Effort |
|---|---|---|---|
| B1 | Queue durable BullMQ/Redis (remplace les `Map` in-memory) ; reprise des runs au restart ; SSE via Redis pub/sub | `queue/runner.ts`, `delegation.ts`, `events/` | L |
| B2 | Vitest + CI complet (unit plans/metering/pricing + e2e.sh en CI avec services) | `vitest.config.ts`, `.github/workflows/ci.yml` | M |
| B3 | Catalogue de modèles en DB (`ModelPricing`) + admin UI ; modèle inconnu → bloqué ou fallback margé, **jamais $0** | `llm/pricing.ts`, `admin/` | M |
| B4 | Constantes par plan (MAX_ROUNDS, timeouts, delegation depth → `Entitlements`) | `billing/plans.ts`, `runner.ts` | S |
| B5 | Mitigation docker.sock (socket-proxy ou rootless) | `docker/` | M |
| B6 | Approvals v1 (human-in-the-loop) : étape d'approbation dans les workflows + inbox | `workflows/`, frontend | L |

**Acceptance** : `kill -9` pendant 5 runs → reprise ou échec propre avec event ; CI verte requise ; zéro CostLog $0 sur modèle facturé.

## Phase C — « Connecté » (~9 semaines)
*Objectif : les cas d'usage phares (Issue-to-PR, leads, meeting prep) sans bricolage.*

| # | Item | Effort |
|---|---|---|
| C1 | GitHub App native : webhooks signés HMAC, events typés | L |
| C2 | Gmail (Pub/Sub push) + Slack Events API en ingestion native signée | L |
| C3 | Client MCP dynamique (`tools/list` discovery) — fin des subsets hardcodés | L |
| C4 | Éditeur de workflows (édition + branches conditionnelles) ; édition hooks/schedules | L |
| C5 | Galerie de templates publique (growth loop) | M |
| C6 | Polish : ⌘K réel, filtre workspace sur Runs, i18n unifiée | M |

**Acceptance** : issue labellisée → PR sans toucher Arken ; serveur MCP tiers ajouté par URL → tools découverts ; workflow édité avec branchement s'exécute.

## Phase D — « Catégorie & scale » (~10 semaines)
*Objectif : ce qui fait signer Enterprise et parler de nous.*

| # | Item | Effort |
|---|---|---|
| D1 | GATHER sémantique selon `docs/GATHER.md` (embeddings, classification, routage) | L |
| D2 | Office as marketing asset : replay public read-only d'un run + TV-mode | M |
| D3 | Enterprise : SSO SAML/OIDC (WorkOS), `AuditLog` + export, packaging VPC (Helm) | L×3 |
| D4 | Runners multi-node sur la queue B1 ; mémoire par workspace | L |

**Acceptance** : replay partageable utilisé en démo ; login SSO ; export audit ; 2 nodes en prod.

## Alignement pricing (ne jamais vendre ce qui n'existe pas)

| Entitlement / feature | Plan(s) | Devient vrai en |
|---|---|---|
| maxConcurrentRuns, monthlyRunLimit, maxWorkspaces, maxSeats | Tous | **A4** |
| monthlySpendCapUsd (réel, mid-run) | Tous | **A4** (précision marge en B3) |
| `rbac: true` | Team, Enterprise | **A1+A2** |
| `remoteMcp: true` | Pro+ | Gate en **A4**, valeur réelle en **C3** |
| `audit: true` | Team, Enterprise | **D3** — retirer de l'affichage d'ici là |
| `sso`, `vpc` | Enterprise | **D3** |

## Métriques de succès
- **Activation** : signup → 1er run SUCCEEDED > 40 % à J1, médiane < 15 min.
- **Weekly Active Workspaces** : 60 % des workspaces payants.
- **Run success rate** > 95 %.
- **MRR** : Free→Pro > 5 %, churn logo < 3 %/mois.
- **Marge** : 0 % de runs à coût inconnu ; alerte marge tenant < 0 sur 7 j.
