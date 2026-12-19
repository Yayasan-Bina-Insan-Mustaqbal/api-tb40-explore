// The report URL is public. A separate per-submission cookie proves ownership
// without putting profile data or a bearer credential in the shared URL.
migrate((app) => {
  const submissions = app.findCollectionByNameOrId('submissions');
  if (!submissions.fields.getByName('report_owner_hash')) {
    submissions.fields.add(new TextField({ name: 'report_owner_hash', max: 64 }));
    app.save(submissions);
  }
});
