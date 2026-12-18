---
name: Consultation juridique (CNDP / DGI / OMPIC)
description: Use when the user asks a Moroccan legal, tax, data-protection or IP question, wants a law article, an official form, a document, or says "istichara 9anonia" / "consultation juridique". Queries the local official-document corpus with citations instead of answering from memory.
---

# Consultation juridique — corpus officiel local

Corpus : `<racine du projet>/legal_index.json`, construit par `npm run index` à partir des documents officiels CNDP / DGI / OMPIC.
**Ne jamais répondre de mémoire.** Toute réponse doit venir du corpus.

## Méthode (économe en tokens)

1. Délègue à un **subagent `general`** avec ce prompt :

   > Dans la racine du projet (ce dépôt), exécute exactement : `node ask.mjs --top-k 5 "<QUESTION>"`
   > (ajoute `--source cndp`, `--source dgi` ou `--source ompic` si l'utilisateur précise le domaine).
   > Retourne UNIQUEMENT la réponse obtenue et la liste des sources (titre, page, URL officielle).
   > Aucun commentaire, aucun code, aucun résumé supplémentaire.

   Le subagent a un contexte neuf : l'index (centaines de Mo) et la sortie brute du shell ne polluent pas la conversation principale.

2. Relaie à l'utilisateur ce retour **tel quel**, en gardant les citations `[n]` et les liens officiels.

3. Si le subagent n'est pas disponible, exécute la commande directement, mais ne remonte que la réponse + les sources.

## Règles strictes

- N'invente aucun article de loi, aucun chiffre, aucune date.
- Si l'outil répond « Je ne trouve pas cette information dans les documents indexés », transmets exactement ce message sans le compléter.
- Termine toujours par : ⚠️ Aide documentaire, pas un avis juridique. Vérifie le texte officiel et consulte un avocat.
- Réponds dans la langue de l'utilisateur (français ou darija).
- Si l'utilisateur demande le document lui-même, donne le chemin du fichier correspondant dans `legal_docs/`, **sans ouvrir le PDF dans le contexte**.

## Interface graphique (si l'utilisateur ne veut pas le terminal)

`npm run chat:web` puis `http://127.0.0.1:3000`.
Le chat web a les filtres CNDP/DGI/OMPIC, les citations cliquables et le disclaimer permanent.
