import fs from 'node:fs';
import path from 'node:path';

// The right foot of a building's card «Από 01/01/<έτος>» says what is owed UP TO TODAY
// (order F2T): its own key, in the Greek the owner approved. The old key «Rent owed»
// keeps its other reader (the rents table).
const LANGUAGES = ['en', 'el', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const common = (l) =>
  JSON.parse(
    fs.readFileSync(path.join(__dirname, `../../locales/${l}/common.json`), 'utf8')
  );
const dashboard = fs.readFileSync(
  path.join(__dirname, '../components/buildings/BuildingDashboard.js'),
  'utf8'
);
// the rent bar of the card: from its label to the owner bar's
const rentBar = dashboard.slice(
  dashboard.indexOf("label={t('Rent collected')}"),
  dashboard.indexOf("label={t('Owner expenses short')}")
);

describe('the building card, right foot of the rent bar', () => {
  it('prints the key «Rent owed to date», not «Rent owed»', () => {
    expect(rentBar).toContain("{t('Rent owed to date')}:");
    expect(rentBar).not.toContain("t('Rent owed')");
  });

  it('is «Ανεξόφλητο έως σήμερα» in Greek', () => {
    expect(common('el')['Rent owed to date']).toBe('Ανεξόφλητο έως σήμερα');
  });

  it.each(LANGUAGES)('has its own wording in %s, beside the old one', (l) => {
    const file = common(l);
    expect(file['Rent owed to date'].trim()).not.toBe('');
    expect(file['Rent owed to date']).not.toBe(file['Rent owed']);
    expect(file['Rent owed to date']).not.toMatch(/[!—]/);
  });

  it('keeps «Rent owed» as it was for the rents table', () => {
    expect(common('el')['Rent owed']).toBe('Ανεξόφλητο');
  });
});
