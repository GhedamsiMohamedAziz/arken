# ARKEN — Stratégie Produit Complète

*Document de lancement startup · 7 juillet 2026 · statut : DRAFT à valider*
*Basé sur : audit complet du code (backend ~8 700 LOC, frontend complet), spec GATHER, recherche marché 2026.*

---

## 1. Analyse du produit existant

### Ce qui est fort (et rare)
| Atout | Preuve dans le code | Pourquoi ça compte |
|---|---|---|
| **Exécution sécurisée par construction** | Containers durcis (non-root, CapDrop ALL, rootfs RO), egress lockdown via socat, zéro secret en container, tokens éphémères hashés, proxy MCP OAuth hôte | C'est LE blocage n°1 des équipes qui veulent des agents autonomes : « je ne lui donne pas mes credentials ». Arken résout ça architecturalement, pas par promesse. |
| **Gouvernance des coûts native** | Gateway LLM = point de passage unique ; chaque token → `CostLog` + `UsageRecord` ; spend caps par plan | La 2e objection : « ça va coûter combien ? ». Le CFO peut dire oui. Aligné avec la tendance 2026 du pricing hybride usage. |
| **L'OpenCode Office** | Page Gather : bureau pixel-art vivant, agents = personnages, délégations = déplacements, sons d'échec, click-through vers le stream | Personne d'autre ne rend l'exécution d'agents *légible et regardable*. C'est l'âme du produit, l'asset marketing, et la boucle de rétention. |
| **Équipe d'agents typés + délégation** | Planner/Developer/QA/Reviewer/Marketing, workflow « Ship Feature », `delegate_to_agent` guardé (depth 2, coût roll-up) | Le pattern que le marché 2026 a validé (agent teams role-based). Arken l'a déjà, avec le trace tree pour l'auditer. |
| **UI étonnamment complète** | CRUD réels partout (workspaces, agents, runs, workflows, automations, MCP OAuth, billing Stripe, admin) | La distance jusqu'au « vendable » est courte : c'est du câblage, pas de la construction. |

### Ce qui est faible / risqué
| Faiblesse | Gravité | Détail |
|---|---|---|
| **RBAC vendu mais inexistant** | 🔴 Risque commercial & légal | `Role` signé dans le JWT, jamais vérifié. Tout membre = owner de fait. Le plan Team ($99/siège) vend `rbac: true`. Vendre une feature de sécurité absente à des équipes = churn assuré + exposition juridique. |
| **Monétisation non appliquée** | 🔴 Revenu | `BILLING_ENFORCE_QUOTAS=false` ; entitlements non vérifiés ; modèle LLM inconnu → coût $0 silencieux (marge négative invisible). |
| **Aucun email transactionnel** | 🔴 Produit cassé | Reset password = lien loggé serveur. Un client payant qui perd son mot de passe est perdu. Pas d'invitations, pas d'alertes. |
| **Plafond single-node** | 🟠 Croissance | Queue/sémaphores/rate-limits in-memory : un restart tue les runs en cours. Un produit d'automatisation qui perd les jobs de ses clients à chaque déploiement ne peut pas se vendre en « fiable ». |
| **Premier écran vide** | 🟠 Activation | `/dashboard` = placeholder « Nothing here yet ». Le moment le plus précieux du funnel est un écran mort. |
| **Intégrations sur-vendues** | 🟠 Confiance | Triggers « Gmail/Notion/Calendar » = labels sur webhook générique ; connecteurs MCP figés (GitHub 7 outils, Slack 3, Calendar 2). |
| **Zéro filet d'ingénierie** | 🟠 Vélocité | 1 commit git vide (code non versionné !), pas de CI, 3 scripts de test. |
| **Pas de human-in-the-loop** | 🟠 Compétitif | Le marché 2026 attend des approbations humaines dans les workflows d'agents. Arken n'en a pas — un agent peut poster sur Slack ou créer une issue sans validation. |
| **Pas de mémoire** | 🟡 Compétitif | Les agents repartent de zéro à chaque run (pas de knowledge persistante par workspace) ; GATHER sémantique = spec non construite. |

### Opportunités de différenciation (fenêtre 2026)
1. **MCP est devenu LE standard** → le proxy MCP d'Arken est un tailwind ; la découverte dynamique (`tools/list`) le transforme en « connectez n'importe quel outil, gouverné ».
2. **Le pricing usage/outcome devient la norme** → le metering append-only d'Arken est prêt ; les concurrents seat-only vont souffrir.
3. **Personne ne rend les agents *regardables*** → l'Office + replay = catégorie « watchable agent workforce ».
4. **Les frameworks (CrewAI, LangGraph) exigent de l'assemblage** ; **Devin est un agent solo sans plateforme** → le milieu « équipe d'agents gouvernée, clé en main, self-serve » est ouvert.

---

## 2. Vision produit

> **Arken : embauchez une équipe d'agents IA que vous pouvez regarder travailler — et dont vous maîtrisez chaque euro et chaque permission.**

- **Cible primaire** : startups et scale-ups (5–50 personnes) — CTO/fondateur technique, EM, growth/ops leads. Persona acheteur : le fondateur qui veut « une équipe en plus » sans headcount. Persona utilisateur : le dev/PM qui délègue des tâches récurrentes.
- **Problèmes résolus** : (1) déléguer du vrai travail à des agents **sans leur confier ses secrets ni sa prod** ; (2) **savoir ce que ça coûte** avant la facture ; (3) **voir et auditer** ce que les agents font ; (4) éviter des semaines d'assemblage de frameworks.
- **Proposition de valeur unique** : *la seule plateforme qui combine exécution gouvernée (isolation + budget + permissions) et exécution légible (Office + trace + replay), en self-serve.*
- **Pourquoi ils choisissent Arken** : sécurité prouvable par l'architecture, coût prévisible, time-to-value < 15 min, et le facteur « wow » de l'Office qui fait exister le produit en démo.
- **Pourquoi ils paient** : le Free fait goûter (1 workspace, quelques runs) ; la valeur quotidienne (triggers + workflows qui tournent seuls) dépasse vite les limites ; Pro/Team = capacité + équipe + gouvernance.

---

## 3. Utilisateurs & parcours

### Rôles utilisateurs (voir §5 pour les permissions)
1. **Owner** (fondateur) — achète, gouverne, invite.
2. **Admin** — configure intégrations, workflows, budgets.
3. **Member** (dev/PM/growth) — lance des runs, crée des workflows, consomme les résultats.
4. **Viewer** (finance/direction) — regarde l'Office, les coûts, les rapports. Zéro action.
5. **Platform Admin** (interne Arken) — support cross-tenant.

### Parcours cible (le fil d'or)
```
Landing page          « Regardez une équipe d'agents shipper une feature » 
                      → un REPLAY LIVE de l'Office tourne sur la home (D2). CTA : Start free.
   ↓
Signup                Email + magic link (l'email transactionnel est un prérequis — A3).
   ↓
Onboarding (5 min)    Wizard 3 étapes : (1) connecte GitHub OU choisis « démo sandbox »,
                      (2) choisis un template (Ship Feature / Standup digest / Veille),
                      (3) lance ton premier run.
   ↓
First value (< 15 min) L'utilisateur VOIT son agent travailler dans l'Office, le résultat
                      arrive (PR, digest Slack, rapport). Confettis + « partage le replay ».
   ↓
Usage quotidien       Les triggers tournent seuls (crons, webhooks). L'Overview raconte :
                      « cette nuit, tes agents ont fait X pour $Y ». L'Office en TV-mode
                      sur l'écran du bureau.
   ↓
Usage avancé          Workflows édités visuellement, agents custom, budgets par workspace,
                      approbations humaines sur actions sensibles, mémoire par workspace.
   ↓
Boucle de rétention   Email hebdo « ta semaine d'agents » (runs, économies, coût) +
                      replays partageables (viralité) + templates communautaires.
```

### Frustrations actuelles à tuer (par persona)
- **Owner** : « je ne peux pas inviter mon équipe » (pas d'invitations), « je ne peux pas limiter ce qu'ils font » (pas de RBAC), « le premier écran est vide ».
- **Member** : « je ne peux pas éditer un workflow » (create+delete only), « la recherche ⌘K ne marche pas », « pourquoi c'est en français ici et en anglais là ? ».
- **Viewer** : n'existe pas aujourd'hui.
- **Tous** : un déploiement d'Arken tue les runs en cours.

---

## 4. Redesign UX (les 10 chantiers)

1. **Overview = mission control** (le chantier n°1). Composer les APIs existantes : hero « tes agents cette semaine » (runs, succès, coût vs cap), activité récente, prochains crons, CTA contextuels (pas de workspace → wizard ; pas de trigger → « automatise ton premier workflow »).
2. **Onboarding wizard + checklist persistante** (connecter · templater · lancer · inviter · automatiser) — jusqu'au premier run réussi.
3. **L'Office promu au rang de feature produit** : gauge tokens/coût par bureau (protocole prêt), **TV-mode plein écran**, **replay partageable** d'un run (les RunEvents immuables existent — c'est un player), légende.
4. **Éditeur de workflows visuel** : édition (aujourd'hui impossible !), réordonnancement, puis branches conditionnelles ; galerie de templates au premier plan.
5. **Boîte d'approbations (human-in-the-loop)** : une étape « approbation » dans les workflows + une inbox « Approvals » ; notification Slack/email avec boutons approuver/rejeter. *Gap compétitif majeur, et rassurant pour la cible.*
6. **Run detail = transcript lisible** (pas seulement une timeline d'événements) : ce que l'agent a pensé/fait/produit, avec le coût par étape.
7. **⌘K réel** : runs, agents, workspaces, workflows, docs.
8. **i18n unifiée** : une langue par défaut (EN), switch FR ; fin du mélange.
9. **Empty states = points de départ** : chaque page vide propose un template ou une action, jamais « Nothing here yet ».
10. **Cohérence** : « Costs » → « Billing & Usage » partout ; rebrand Acme→Arken terminé ; Help avec vraie doc.

---

## 5. Architecture de l'information & pages

### Navigation cible (regroupée par intention)
```
ARKEN
├── Home            (Overview mission-control — refonte)
├── BUILD
│   ├── Agents      (existant, + mémoire par workspace plus tard)
│   ├── Workflows   (+ édition visuelle, + galerie de templates NOUVEAU)
│   └── Templates   (NOUVEAU — galerie use-cases 1-clic : growth loop)
├── OPERATE
│   ├── Runs        (+ filtre workspace, transcript view)
│   ├── Automations (triggers/crons — existant)
│   ├── Approvals   (NOUVEAU — inbox human-in-the-loop)
│   └── Live        (fusion Cockpit + Gather : l'Office en hero + stream + télémétrie)
├── GOVERN
│   ├── Team        (NOUVEAU — membres, rôles, invitations)
│   ├── Billing & Usage (renommé, existant)
│   └── Audit       (NOUVEAU — Team/Enterprise : qui a fait quoi)
├── CONNECT
│   └── Integrations (fusion MCP + sources de triggers : GitHub, Slack, Google, webhooks)
└── Settings / Profile / Help / Admin (existant)
```
**Suppressions/fusions** : Cockpit et Gather se recouvrent (deux pages « temps réel ») → une seule page **Live** avec l'Office en héros. Workspaces devient une notion secondaire (sélecteur contextuel) plutôt qu'une page de premier niveau — le concept parlant pour l'utilisateur est *l'équipe d'agents et ce qu'elle fait*, pas le container.

---

## 6. Rôles & permissions (modèle complet)

| Ressource / Action | Owner | Admin | Member | Viewer |
|---|---|---|---|---|
| Workspaces — voir | ✅ | ✅ | ✅ | ✅ |
| Workspaces — créer/supprimer | ✅ | ✅ | ❌ | ❌ |
| Agents — voir / utiliser | ✅ | ✅ | ✅ | ❌ |
| Agents — créer/éditer/supprimer | ✅ | ✅ | ✅ (les siens) | ❌ |
| Runs — lancer / annuler | ✅ | ✅ | ✅ | ❌ |
| Workflows — créer/éditer | ✅ | ✅ | ✅ | ❌ |
| Triggers & crons — gérer | ✅ | ✅ | ⚠️ (approbation Admin) | ❌ |
| Intégrations (MCP/OAuth) — connecter | ✅ | ✅ | ❌ | ❌ |
| Approvals — approuver | ✅ | ✅ | ⚠️ (si délégué) | ❌ |
| Budgets & spend caps — modifier | ✅ | ✅ | ❌ | ❌ |
| Billing — plan, paiement | ✅ | ❌ | ❌ | ❌ |
| Team — inviter/rôles | ✅ | ✅ (≤ Member) | ❌ | ❌ |
| Audit log — consulter | ✅ | ✅ | ❌ | ✅ (Enterprise option) |
| Office/Live/Coûts — regarder | ✅ | ✅ | ✅ | ✅ |

- **Politiques d'approbation** (Team+) : « toute action MCP d'écriture (post Slack, create issue) requiert approbation », « tout run estimé > $X requiert approbation », par workspace.
- **Rôles custom** : Enterprise (D3).
- **Implémentation** : `requireRole` middleware (le rôle est déjà dans le JWT) + table `Invitation` + politiques par workspace. Phase A.

---

## 7. Cas d'usage (multi-industries)

| # | Cas | Industrie / Persona | Problème → Solution Arken | Features requises | Valeur business |
|---|---|---|---|---|---|
| UC1 | **Issue-to-PR** | SaaS / CTO | Backlog déborde → label sur l'issue, l'équipe d'agents ship, PR ouverte, coût affiché | Workflow seedé ✅, MCP GitHub ✅, trigger GitHub natif (C1), PR tool (C3) | Vélocité dev ×2 sur les petites tâches |
| UC2 | **Standup digest** | Remote team / EM | Réunions de synchro coûteuses → digest auto GitHub+Calendar dans Slack à 8h45 | Crons ✅, 3 connecteurs ✅ — **démo idéale dès aujourd'hui** | 30 min/jour/équipe récupérées |
| UC3 | **Usine à contenu** | E-commerce / Growth | Pas de bande passante contenu → agents génèrent posts+articles depuis le changelog, approbation humaine avant publication | Marketing agent ✅, délégation ✅, Approvals (nouveau) | Pipeline contenu sans headcount |
| UC4 | **Sentinelle QA** | SaaS / QA lead | Régressions découvertes par les clients → tests nocturnes + triage + issue auto | Crons ✅, queue durable (B1) | Incidents clients −50 % |
| UC5 | **Enrichissement de leads** | Agence / Sales | Leads non qualifiés → enrichissement web + scoring + fiche Slack + créneau | Webhooks ✅, Browser/HTTP ✅ — **2e démo idéale** | Taux de réponse ×3 |
| UC6 | **Veille concurrentielle** | Fintech / PM | Veille manuelle oubliée → scrape hebdo + diff + digest | Crons ✅, mémoire par workspace (nouveau) | Décisions produit informées |
| UC7 | **Triage d'incidents** | Scale-up / SRE | On-call noyé → agent lit la stack, reproduit en sandbox (zéro accès prod), propose un fix | Délégation ✅, trace ✅, HA (B1), RBAC (A1) | MTTR −40 % |
| UC8 | **Client reporting** | Agence / Account manager | Rapports clients chronophages → agents compilent métriques + rédigent + envoient après approbation | Calendar/HTTP ✅, Approvals, email sortant (A3) | 1 jour/mois/client récupéré |
| UC9 | **Compliance watch** | Fintech / Ops | Changements réglementaires ratés → veille sources officielles + alerte + mémo | Browser ✅, mémoire, audit (D3) | Risque réglementaire réduit |
| UC10 | **Le bureau vivant** | Transverse / Fondateur | « Que font mes agents ? » → Office en TV-mode, replays partagés en démo/all-hands | Office ✅ + gauge/replay (D2) | Rétention + viralité |

---

## 8. Business model

### Plans (validés, à rendre VRAIS avant de vendre)
| | Free | Pro $49/siège | Team $99/siège | Enterprise |
|---|---|---|---|---|
| Workspaces | 1 | 5 | 20 | ∞ |
| Runs/mois | 50 | 1 000 | 5 000 | custom |
| Runs concurrents | 1 | 3 | 10 | custom |
| Spend cap LLM | $5 | $100 | $500 | custom |
| Sièges | 1 | 5 | 25 | ∞ |
| MCP distant (discovery) | ❌ | ✅ | ✅ | ✅ |
| RBAC + Approvals | ❌ | ❌ | ✅ | ✅ + rôles custom |
| Audit log | ❌ | ❌ | ✅ | ✅ + export/SIEM |
| SSO / VPC | ❌ | ❌ | ❌ | ✅ |

### Évolutions (tendance 2026 : hybride usage)
1. **Crédits d'usage** au-delà du cap inclus (marge sur tokens + compute-minutes — le metering existe) : transforme le spend cap en levier de revenu, pas seulement de contrôle.
2. **BYOK Enterprise** (bring-your-own-keys Anthropic/OpenAI) : Arken facture la plateforme, pas les tokens — lève l'objection « marge sur mes tokens ».
3. **Marketplace de templates** (workflows communautaires, rev-share) : growth loop + lock-in doux.
4. **Positionnement prix** : « le coût d'un stagiaire, l'output d'une équipe » — ancrer contre le headcount, pas contre les outils.

### Intégrité (préalable non négociable)
Activer l'enforcement (A4), catalogue de modèles en DB avec fallback margé (B3), et **retirer de l'affichage tout ce qui n'existe pas encore** (audit/SSO tant que D3 n'est pas livré).

---

## 9. Pensée compétitive

| Concurrent | Leur force | Leur faiblesse exploitable |
|---|---|---|
| **Frameworks** (LangGraph, CrewAI, AutoGen) | Flexibilité, open-source, mindshare dev | Des semaines d'assemblage ; zéro gouvernance/tenancy/coûts ; pas d'UI. Arken = « CrewAI sans l'assembler, avec un CFO dedans ». |
| **Devin & co** (agents coder solo) | Autonomie impressionnante | Agent unique, pas d'équipe, pas de plateforme multi-tenant, coût opaque, cible dev only. |
| **Zapier/n8n + IA** | Distribution énorme, familiarité | Pas d'exécution de code isolée, pas d'agents typés qui collaborent, pas de délégation. |
| **All-in-one** (Taskade Genesis…) | Simplicité grand public | Pas de story sécurité/isolation ; pas crédible pour du code ou des credentials d'entreprise. |

**Le coup de catégorie** : *« The watchable, governable AI workforce »*. Trois actes : (1) la **sécurité prouvable** en whitepaper (l'architecture egress-lock est publiable telle quelle) + SOC 2 en D ; (2) le **replay public de l'Office** comme format viral (chaque run réussi = un asset marketing partageable) ; (3) la **galerie de templates** comme SEO/onboarding (chaque cas d'usage = une landing page + un déploiement 1-clic).

---

## 10. Roadmap & recommandations finales

### Roadmap (reprend les phases A–D validées, enrichies produit)
- **Phase A — « Beta vendable »** (~5 sem.) : RBAC (`requireRole`) + Invitations + page Team · emails transactionnels (Resend) · enforcement quotas ON + spend cap au niveau gateway · **Overview mission-control** · **onboarding wizard + 2 templates démo (UC2, UC5)** · rebrand terminé · **git + CI de base (le code n'est même pas versionné)**.
- **Phase B — « Fiable »** (~7 sem.) : queue durable BullMQ/Redis (reprise des runs) · vitest + CI · catalogue de modèles en DB (fin du $0 silencieux) · constantes par plan · mitigation docker.sock · **Approvals v1 (human-in-the-loop)**.
- **Phase C — « Connecté »** (~9 sem.) : GitHub App native signée · Gmail/Slack events natifs · client MCP dynamique (discovery) · **éditeur de workflows (édition + branches)** · galerie de templates publique · ⌘K réel, i18n, filtre workspace.
- **Phase D — « Catégorie »** (~10 sem.) : GATHER sémantique (spec existante) · **replay public de l'Office + TV-mode** (asset viral) · mémoire par workspace · SSO/Audit/VPC (Enterprise) · runners multi-node.

**Priorisation (valeur × effort)** : 1. Overview+onboarding (activation) · 2. RBAC+invitations+email (vendable) · 3. Enforcement+pricing (revenu) · 4. Queue durable (confiance) · 5. Approvals (différenciation cible) · 6. Templates (growth) · 7. Replay Office (catégorie).

### 10 recommandations finales (dans l'ordre)
1. **Versionne le code aujourd'hui** (git + CI). Tout le reste est fragile sans ça.
2. **Ne vends jamais ce qui n'existe pas** : retire `audit`/`sso` de l'affichage, livre `rbac` avant de le facturer.
3. **Fais de l'Overview le produit** : c'est le premier écran ; il doit raconter « tes agents travaillent pour toi ».
4. **Time-to-value < 15 min** : wizard + templates UC2/UC5 (déjà faisables avec l'existant).
5. **Active l'argent** : enforcement ON, catalogue modèles, emails — trois semaines qui transforment une démo en business.
6. **Fiabilise avant de scaler le marketing** : la queue durable est le ticket d'entrée du mot « production ».
7. **Ajoute les Approvals** : c'est LE feature de confiance pour ta cible, et un différenciateur vs frameworks.
8. **Fusionne Cockpit+Gather en « Live »** avec l'Office en héros : une seule page temps réel, spectaculaire.
9. **Exploite l'Office en marketing** : replays publics partageables — aucun concurrent ne peut copier ça vite.
10. **Publie le whitepaper sécurité** : l'architecture (egress-lock, zero-secrets, cost choke point) est ton meilleur contenu commercial.

---

*Annexe : le détail d'implémentation par phase (fichiers, critères d'acceptation, alignement pricing, métriques, vérification) vit dans le plan d'exécution (`~/.claude/plans/fuzzy-waddling-honey.md`) et doit être promu dans ce repo (`docs/ROADMAP.md`) au démarrage de la Phase A.*
