# Agents Panel pour OpenCode

[English](README.md)

Crée, modifie et utilise tes agents OpenCode depuis un panneau, sans toucher aux fichiers. Fonctionne avec les modèles locaux et hébergés.

<p>
  <img src="docs/panneau.png" width="800" alt="Le panneau Agents à côté d'une conversation">
</p>
<p>
  <img src="docs/formulaire.png" width="800" alt="Le formulaire d'un agent : modèle, couleur, icône et droits">
</p>
<p>
  <img src="docs/depenses.png" width="416" alt="Six agents d'une conversation sur trois niveaux, chacun avec sa couleur et son icône">
</p>

**[Voir la démo](docs/demo-fr.mp4)** (56 secondes, sans son)

## Fonctions

- **Liste des agents** : couleur, icône, modèle, rôle et origine. Les agents intégrés et ceux de `opencode.json` sont là aussi.
- **Un clic pour utiliser un agent** dans la conversation, avec son modèle. Un sous-agent ne peut pas mener une conversation : un clic lui confie une tâche.
- **Créer, modifier, dupliquer, supprimer** : nom, description, rôle, modèle, niveau de réflexion, couleur, icône, et cinq droits simples (autorisé, demander, interdit).
- **Une couleur et une icône par agent** : 8 couleurs et 16 icônes, avec un aperçu. On les retrouve dans la liste, les tâches et l'arbre. Celles des agents intégrés sont fixes. L'icône est notée dans le fichier de l'agent par une ligne de commentaire (`# agents-panel icon: eye`) : l'agent marche aussi sans le plugin.
- **Modèles prêts à l'emploi** : relecteur de code, rédacteur, testeur.
- **Confier une tâche** : l'agent travaille dans sa propre conversation. Le panneau montre où il en est, puis son résultat.
- **Dépenses par agent** : un arbre montre l'agent principal et tous ceux qu'il appelle, à tous les niveaux, avec leur état, leurs tokens, leur coût et leur temps de travail. Les traits prennent la couleur de l'agent qui appelle. Le total compte chaque agent une seule fois. Clique sur une ligne pour ouvrir la conversation de cet agent.
- **Arrêter un agent en cours** : un bouton sur sa ligne l'arrête, avec tous ceux qu'il a lancés. Sa conversation reste, et l'agent qui l'a appelé est prévenu et continue.
- **Français et anglais**, selon la langue d'OpenCode. Thèmes clair et sombre.

## Installer

Il faut OpenCode Desktop 2.6 ou plus, Git et Node.js.

```bash
git clone https://github.com/tazmen3/opencode-agents-panel.git
cd opencode-agents-panel
node install.mjs
```

Redémarre OpenCode, puis choisis **Activer** quand il demande pour « Agents Panel ». Le plugin demande le droit d'envoyer des actions au serveur OpenCode : il en a besoin pour enregistrer tes agents et leur confier des tâches.

Pour mettre à jour, lance `git pull`, puis de nouveau `node install.mjs`.

Testé sur Ubuntu avec OpenCode 2.6.7. Pas testé sur macOS ni Windows. L'API d'interface d'OpenCode est encore expérimentale : une mise à jour d'OpenCode peut casser le plugin.

## Utiliser

Ouvre une conversation, puis clique sur l'étoile bleue **Agents**, en haut à droite. Tu peux aussi taper `/agents-panneau`.

## À savoir

- Tes agents sont des fichiers OpenCode normaux, dans `~/.config/opencode/agents/` ou dans `.opencode/agents/` du projet. Ils marchent encore sans le plugin.
- Avant de changer ou de supprimer un fichier, le plugin en garde une copie dans `~/.config/opencode/agents-panel-backups/`. Tes commentaires et les réglages qu'il ne connaît pas restent en place.
- Il n'écrit jamais dans `opencode.json`. Les agents définis là se modifient à la main, ou se dupliquent.
- Un agent qui ne doit rien modifier ne doit pas non plus lancer de commandes ni de sous-agents : sinon il peut passer par là. Le formulaire te prévient. Interdire les sous-agents interdit aussi d'ouvrir ou d'utiliser une autre conversation et de créer des automatisations.
- Les tokens comptent tout ce que le modèle a lu et écrit, cache compris. Le temps comprend l'attente de ta réponse. Des agents peuvent travailler en même temps : le temps total peut donc dépasser le temps écoulé.
- « Prix inconnu » : OpenCode n'a pas de tarif pour ce modèle, par exemple un modèle local. « ≥ » : une partie du total n'a pas de prix connu. Les coûts sont ceux que calcule OpenCode, pas une facture.
- Une conversation dupliquée (fork) repart de zéro. Un sous-agent supprimé disparaît du total.
- Les outils ajoutés par des serveurs MCP ou d'autres plugins gardent leurs propres règles. Les cinq droits ne les bloquent pas.

## À voir aussi

[Context Panel](https://github.com/tazmen3/opencode-context-panel) : vois ce qui remplit ton contexte et choisis quand OpenCode le compacte. Les deux plugins marchent côte à côte.

## Retirer

Supprime `~/.config/opencode/plugins/opencode-agents-panel`. Tes agents restent.

## Développer

```bash
npm install
npm run check
npm test
npm run build
```

L'interface est dans `gui/`, la lecture et l'écriture des fichiers dans `src/`. Pour ajouter une langue, copie `gui/locales/en.json`.

## Licence

[Apache-2.0](LICENSE). Code inclus : [licences tierces](THIRD_PARTY_LICENSES.md). Projet indépendant, sans lien avec OpenCode.
