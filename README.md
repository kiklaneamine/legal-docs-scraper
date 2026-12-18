# legal-docs-scraper

Scraper **propre et safe** (Node.js ≥ 18) pour les documents officiels de **CNDP**, **DGI** et **OMPIC**.

Workflow en deux temps :

1. `npm run discover` → **dry-run** : liste les liens de documents trouvés, **sans télécharger les fichiers**.
2. Vous vérifiez `reports/discovery_report.md` / `.csv`.
3. `npm run download` → téléchargement avec validation (`%PDF` / magic bytes) + déduplication.

## Installation

```powershell
cd <chemin du dépôt>   # ex. C:\Users\hl\legal_docs_scraper
npm install
```

Dépendance : `node-html-parser` (parser HTML, équivalent de BeautifulSoup). Le HTTP utilise le `fetch` natif de Node. `npm audit` : 0 vulnérabilité.

## 1. Discovery (dry-run)

```powershell
npm run discover
# options utiles :
node discover.mjs --source dgi
node discover.mjs --probe          # HEAD sur chaque doc (content-type / taille), toujours sans body
node discover.mjs --max-pages 15   # limite de pages listing par source
node discover.mjs --render         # fallback Playwright si une page est rendue en JS
```

Sorties dans `reports/` :

| Fichier | Rôle |
|---|---|
| `discovery_report.json` | données complètes (source, url, normalized_url, title, ext, found_on…) |
| `discovery_report.csv` | même contenu en CSV, facile à filtrer dans Excel |
| `discovery_report.md` | rapport lisible pour vérification avant téléchargement |

Le dry-run ne fait que des requêtes **GET sur les pages de listing** (et éventuellement des **HEAD** avec `--probe`). **Aucun corps de PDF n'est téléchargé.**

## 2. Download (après vérification)

```powershell
npm run download
# exemples :
node download.mjs --source ompic --category formulaires
node download.mjs --limit 5
```

Fichiers rangés dans :

```
legal_docs/cndp/<categorie>/
legal_docs/dgi/<categorie>/
legal_docs/ompic/<categorie>/
```

Traçabilité : `manifest.json` (source, url, title, category, local_path, sha256, bytes, content_type, status, date)
et `download_log.csv` (colonnes demandées : source, url, title, local_path, sha256, status, date).

Statuts possibles : `ok`, `duplicate_url`, `duplicate_hash`, `skipped_robots`, `http_error_*`,
`html_disguised_as_pdf`, `bad_pdf_magic`, `content_type_mismatch`, `too_small`, `body_too_large`.

## Règles de sécurité intégrées

- **Rate limiting** : 1,5 s – 3 s entre deux requêtes, **par domaine**, avec jitter.
- **Timeouts** : 20 s (listing) / 60 s (download), **3 essais** avec backoff exponentiel + `Retry-After`.
- **robots.txt** respecté par défaut (cache par origine, `Crawl-delay` honoré). Les erreurs de récupération de robots.txt sont signalées dans le rapport.
- **Domain allowlist** : uniquement `cndp.ma`, `tax.gov.ma`, `ompic.ma` (et leurs sous-domaines). Les liens externes (ex. `ompic.org.ma`) sont ignorés.
- **Extensions** : `.pdf`, `.doc`, `.docx` uniquement ; `.pdf.crdownload` est rejeté.
- **Validation binaire** : magic bytes `%PDF-`, `PK\x03\x04` (docx) ou `D0 CF 11 E0…` (doc) + contrôle `Content-Type`. Une page HTML nommée `.pdf` est rejetée.
- **Déduplication** : URL normalisée (fragment retiré, query triée, paramètres volatils comme `CACHEID` supprimés) **et** SHA-256 du contenu.
- **Écriture atomique** : fichier `.part` puis renommage seulement après validation.

## ✅ Tests (avant mise sur GitHub)

```powershell
npm test
```

La suite vérifie : syntaxe de tous les `.mjs`, allowlist et normalisation d'URL, magic bytes (PDF/DOC/DOCX), BM25, extraction réelle d'un PDF + DOCX + DOC, cohérence `discovery_report.json` / `manifest.json` / `download_log.csv` / `legal_index.json`, réponse RAG citée + disclaimer, endpoints du chat web, `npm audit` (0 vulnérabilité) et absence de secrets.

Résultat attendu : **27 PASS | 0 FAIL | 0 SKIP**. Les tests du serveur web passent en `SKIP` si `npm run chat:web` n'est pas lancé.

Dernier run : ✅ **27 PASS | 0 FAIL | 0 SKIP** (17 déc. 2026).

## GitHub (open source)

📦 **https://github.com/kiklaneamine/legal-docs-scraper** (public, branche `main`, commit initial `e7029ce`).

`.gitignore` exclut volontairement `node_modules/`, `legal_docs/`, `reports/`, `legal_index.json`, `*.zip` et `.env` : seul le **code source** est versionné (les documents restent la propriété de CNDP / DGI / OMPIC — voir `LICENSE`). Le skill OpenCode `legal-consult` est fourni dans `.opencode/skills/legal-consult/SKILL.md` (chemins portables).

Pour cloner et contribuer :

```powershell
git clone https://github.com/kiklaneamine/legal-docs-scraper.git
cd legal-docs-scraper
npm install
npm run discover      # dry-run : rapport dans reports/
npm run download      # après vérification du rapport
npm run index
npm test
```

## À propos du User-Agent

- CNDP / OMPIC : `LegalDocsBot/1.0 (+contact)` — user-agent explicite et identifiable.
- **DGI (`tax.gov.ma`)** : son appliance F5 renvoie **HTTP 405** pour tout UA contenant `bot`. Un UA navigateur est donc utilisé **uniquement pour ce domaine** (voir `config.mjs`, `userAgentByHostSuffix`). Si vous avez un UA bot officiel fourni par la DGI, remplacez la valeur dans `config.mjs`.

## Fallback JavaScript (optionnel)

Les trois sites testés rendent leurs listes en HTML statique. Si une page change et que les liens disparaissent :

```powershell
npm i -D playwright
npx playwright install chromium
node discover.mjs --render
```

Le fallback n'est chargé **que** avec `--render` et uniquement pour une page sans liens exploitables.

## Personnalisation

- `seeds.json` : ajoutez/modifiez les pages de listing (champs `url`, `category`, `label`).
- `config.mjs` : délai, retries, timeout, profondeur de suivi (`follow.maxDepth`), allowlist, chemins de sortie.

> Respectez les conditions d'utilisation des sites. En cas de doute, privilégiez `--probe` et un `--limit` faible pour le premier essai.

---

## 3. Agent juridique (RAG — CLI + interface web) ⚖️

Assistant documentaire qui répond **uniquement à partir des documents officiels téléchargés**, avec **citations** et **disclaimer**. LLM utilisé : `opencode/big-pickle` via `opencode run` (aucune clé API à configurer).

### 3.1 Construire l'index (une fois après le download)

```powershell
npm run index
# options : node index.mjs --source dgi ; node index.mjs --limit 10
```

`index.mjs` lit les `.pdf` / `.docx` / `.doc` de `legal_docs/`, extrait le texte **avec numéro de page** (`pdfjs-dist`, `mammoth`, `word-extractor`), découpe en chunks avec chevauchement, et écrit `legal_index.json`.

### 3.2 Poser une question

```powershell
npm run ask -- "Quelles sont les conditions du transfert de données hors du Maroc ?"
npm run ask -- --source dgi "Quel est le taux de TVA applicable ?"
npm run ask -- --source ompic --category formulaires "Quel formulaire pour une marque ?"
npm run chat                      # mode interactif (terminal)
npm run ask:raw -- "recherche"    # afficher les extraits sans appeler le LLM
```

### 3.3 Interface web (recommandé — pas de terminal)

```powershell
npm run chat:web
```

Ouvre ensuite **http://127.0.0.1:3000** dans ton navigateur. Interface de chat avec :

- bulles de conversation, bouton **Envoyer**, `Entrée` pour envoyer ;
- filtre **CNDP / DGI / OMPIC** en haut à droite ;
- réponses avec citations `[n]` cliquables → cartes sources (titre, page, **lien officiel**, chemin local) ;
- bandeau disclaimer permanent, questions suggérées au démarrage.

Le serveur n'écoute que sur `127.0.0.1` (machine locale). Port modifiable avec `PORT=8080 npm run chat:web`.

### 3.4 Sécurité de l'agent

- **Grounding strict** : le prompt interdit d'inventer loi/article/date ; si l'info est absente, le modèle répond `"Je ne trouve pas cette information dans les documents indexés."`
- **Citations obligatoires** `[n]` + sources affichées avec le lien officiel.
- **Disclaimer ajouté automatiquement** : *« Aide documentaire, pas un avis juridique. Vérifie le texte officiel et consulte un avocat. »*
- **Pas de clé API** : `opencode run -m opencode/big-pickle --archived --format json` (session archivée, pas de pollution de l'historique). Variable `LEGAL_MODEL` pour changer de modèle.
- **Recherche BM25 locale** (TF-IDF + BM25 implémenté dans `lib/search.mjs`) : aucun embedding, aucun service externe, aucun document envoyé hors machine sauf le prompt de question vers le LLM choisi.

> ⚠️ Les documents peuvent être anciens ou abrogés : l'agent aide à retrouver le texte, il ne remplace pas un avocat ni une vérification de la version en vigueur.
