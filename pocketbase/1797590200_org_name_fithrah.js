// Correct the display name only; the code (slug) stays so shared ?org= links keep working.
migrate((app) => {
  const found = app.findRecordsByFilter('organizations', 'code = {:code}', '', 1, 0, { code: 'rumah-belajar-al-fitrah' });
  if (!found.length) return;
  found[0].set('name', 'Rumah Belajar Al Fithrah');
  app.save(found[0]);
});
