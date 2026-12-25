# METROPOLE — Tarnów

Przeglądarkowa minigra symulacji i zarządzania komunikacją miejską w Tarnowie (HTML / CSS / JS + Leaflet + OSRM).

## Co zawiera wersja 2.4
- Mapa Tarnowa (Leaflet + OpenStreetMap) z dodawaniem i usuwaniem przystanków
- Tworzenie i edycja linii autobusowych z routingiem po ulicach (OSRM) i rozsuwaniem równoległych tras
- Zarządzanie autobusami i przypisywanie ich do linii
- Symulacja pasażerów (kolejki na przystankach, wsiadanie/wysiadanie pod cel i kierunek)
- Zegar symulacji (05:00–24:00) z przerwą nocną, prędkości 1×–16× i zapisywaniem stanu w `localStorage`

## Jak uruchomić w Visual Studio Code
1. Otwórz ten folder w VS Code.
2. Otwórz plik `index.html` w przeglądarce (np. przez rozszerzenie **Live Server** → kliknij prawym na `index.html` → *Open with Live Server*).
3. Po kolejnych zmianach na GitHubie kliknij ikonę **Source Control** po lewej stronie w VS Code i wybierz **Sync Changes / Pull**.
