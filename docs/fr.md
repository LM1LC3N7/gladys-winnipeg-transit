# Winnipeg Bus Departures

Les **prochains bus** à cinq arrêts de Winnipeg au plus et les **avis de
service** du réseau, dans Gladys.
Données fournies avec la permission de Winnipeg Transit, un service de la
Ville de Winnipeg.

Cette intégration n'est pas officielle : elle n'est ni liée à Winnipeg Transit
ou à la Ville de Winnipeg, ni approuvée ou parrainée par elles, et ce n'est pas
une source officielle. Vérifiez sur winnipegtransit.com ou à l'arrêt avant de
partir. Elle n'a **jamais été testée avec une vraie clé** ni sur une vraie
installation Gladys par son auteur : les réponses de l'Open Data Web Service
(API v4) ont été simulées dans les tests d'après sa documentation et une vraie
réponse publiée par un client open source ; seule la réponse à une clé absente
a été vue en vrai.

## Pour commencer

1. **Obtenez une clé d'API gratuite.** Créez un compte sur
   l'[Open Data Web Service](https://api.winnipegtransit.com/home/users/new),
   acceptez ses [conditions d'utilisation](https://api.winnipegtransit.com/home/terms),
   et copiez la clé qu'il vous donne.
2. **Trouvez les numéros d'arrêt.** Chaque arrêt a un numéro à cinq chiffres,
   affiché sur son panneau et dans le planificateur de trajet de
   winnipegtransit.com (ex. 10064).
3. **Installez l'intégration**, collez la clé, saisissez les numéros d'arrêt
   dans sa configuration et enregistrez. Ouvrez l'onglet **Découvrir** et
   appuyez sur **Ajouter** pour chaque arrêt, et pour « Avis bus Winnipeg » si
   vous les voulez. Un appareil d'arrêt prend son numéro et le nom que le
   service lui donne (« 10064 WB Portage@Main ») après la première lecture,
   sauf si vous avez saisi un nom (30 caractères au plus).

**Un appareil par emplacement d'arrêt.** Un appareil appartient à un
emplacement et à son numéro d'arrêt : si vous saisissez un autre numéro dans
un emplacement, l'intégration propose un nouvel appareil ; l'ancien n'est plus
mis à jour et garde ses dernières valeurs (la page de configuration le liste
sous « Plus mis à jour » : supprimez-le dans Gladys). Changer le filtre de
lignes garde l'appareil. Deux emplacements peuvent suivre le même arrêt avec
des lignes différentes : ils partagent une requête.

## Ce que montre chaque appareil

| Fonction                 | Type     | Contenu                                                                                                                                                             |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prochain départ          | texte    | « 11 → Glenway dans 4 min (14:04, 2 min de retard) » ; « à l'approche » sous une minute ; « horaire théorique » quand aucun bus ne donne sa position pour ce trajet |
| Départ suivant           | texte    | la même chose pour le suivant                                                                                                                                       |
| Départs (30 min)         | compteur | pour les scènes, ex. « plus que 0 »                                                                                                                                 |
| Départs                  | texte    | « 14:00 · 11 → Glenway 4, 11 min · BLUE → Downtown 6 min »                                                                                                          |
| Avis de service en cours | compteur | sur l'appareil « Avis bus Winnipeg » : les avis du réseau de lignes régulières et les avis généraux                                                                 |
| Avis de service          | texte    | l'avis le plus urgent (priorité 1 d'abord) et combien d'autres                                                                                                      |

Les heures sont celles de Winnipeg. Le service donne les départs des deux
prochaines heures. Chaque lecture publie toutes les valeurs : un départ qui a
disparu devient « Aucun départ suivant (lu à 14:05) », jamais un nombre laissé
derrière. Un trajet annulé n'est pas un départ. Une lecture en échec ou
illisible ne publie **rien** (pas de 0) : la page de configuration dit
pourquoi et depuis quand. Les textes du service (noms d'arrêt, destinations,
avis) sont en anglais.

Le déclencheur de scène **Nouvel avis de service des bus de Winnipeg** se
déclenche une fois pour un avis vu pour la première fois, mis à jour dans les
dernières 24 heures (la première lecture apprend seulement les avis déjà là).
Son titre, son texte, sa priorité (1 haute, 5 basse) et son identifiant sont
disponibles pour la scène.

## Requêtes et limites

- Une requête par numéro d'arrêt suivi et par lecture (une minute par défaut,
  réglage « Intervalle de lecture », 60 à 900 s), et une requête pour les avis
  toutes les 10 minutes. Une requête à la fois, à 1 s d'intervalle au moins.
- Le service accepte **100 requêtes par minute** par clé et par adresse
  (documentation lue le 2026-12-04). L'intégration n'en envoie jamais plus de
  50 en une minute (5 arrêts et les avis en font 6), pour que la même clé
  puisse servir à autre chose.
- Un 429 (« trop de requêtes ») met en pause les arrêts et les avis à partir
  de 2 minutes, doublées jusqu'à 6 heures, plus longtemps si le service le
  demande (`Retry-After`) ; une erreur du serveur ou une réponse inattendue
  met ce service en pause à partir d'une minute, doublée jusqu'à 6 heures. Les
  pauses sont gardées dans `/data`.
- Si le service **refuse la clé** (sa réponse « Invalid API Key » pour un
  arrêt), plus rien n'est envoyé avec elle, même après un redémarrage, tant
  que vous ne saisissez pas une autre clé ou n'appuyez pas sur **Voir la
  dernière lecture / réessayer la clé**, qui envoie une requête avec elle (une
  minute au moins après la précédente). Une réussite lève le refus. Un HTTP
  401 ou 403, et toute réponse des avis, ne comptent pas comme un refus.
- Un redémarrage, une reconnexion, une configuration enregistrée sans
  changement et la Découverte ne lisent jamais plus tôt que l'intervalle. Le
  bouton ne lit que pour réessayer une clé refusée, comme dit plus haut.

## Votre clé

La clé est gardée par Gladys dans sa base, jamais réaffichée, et envoyée
seulement à Winnipeg Transit (dans l'adresse de chaque requête, comme le
service l'exige). L'intégration ne l'écrit jamais dans ses journaux, son
statut ni `/data` : elle y garde deux empreintes salées de 8 bits d'une clé
refusée, assez pour savoir « une autre clé » après un redémarrage, bien trop
courtes pour retrouver la clé. Une clé saisie pendant que l'intégration tourne
est toujours essayée après un refus ; une clé saisie pendant qu'elle était
arrêtée partage les deux empreintes de la clé refusée une fois sur 65 536
(appuyez alors sur le bouton).

## Dépannage

Le message en haut de la page de configuration dit où en est chaque arrêt et
les avis. Messages courants :

- « Le service ne connaît pas ce numéro d'arrêt » : vérifiez le numéro ;
  redemandé après 30 minutes.
- « Diffère de l'horloge de cette machine » : réglez l'horloge de la machine
  qui fait tourner Gladys.
- « Le fichier d'état de /data est illisible » : l'intégration tourne en
  mémoire, n'écrase jamais le fichier et le relit toutes les 10 secondes.

## Conditions d'utilisation

L'Open Data Web Service est utilisé selon ses conditions d'utilisation (une
licence révocable, tout usage légal, les requêtes peuvent être limitées). Ses
données sont sous la Public Domain Dedication and Licence (PDDL). Voir
`THIRD_PARTY_NOTICES.md`.
