// PocketBase 0.23+ JS migrations. Compose mounts the schema and seeds alongside this file.
migrate((app) => {
  const readJson = (file) => JSON.parse(toString($os.readFile('/pb_migrations/' + file)));
  const collections = app.findAllCollections();
  const ids = {};

  // Bootstrap missing collections in dependency order. The snapshot uses the
  // older schema/options format, while current PocketBase expects flat fields.
  for (const spec of readJson('pb_schema.json')) {
    let collection = collections.find(c => c.name === spec.name);
    if (!collection) {
      const fields = spec.schema.map(({ options, unique, ...definition }) => {
        const field = { ...definition, ...options };
        if (field.type === 'relation') field.collectionId = ids[field.collectionId];
        return field;
      });
      fields.push(
        { name: 'created', type: 'autodate', onCreate: true },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
      );
      collection = new Collection({
        name: spec.name, type: spec.type, fields,
        listRule: spec.listRule, viewRule: spec.viewRule,
        createRule: spec.name === 'organizations' ? null : spec.createRule,
        updateRule: spec.name === 'organizations' ? null : spec.updateRule,
        deleteRule: spec.deleteRule
      });
      if (spec.name === 'events') collection.addIndex('idx_events_code', true, 'code', '');
      app.save(collection);
    }
    ids[spec.id] = collection.id;
  }

  const organizations = app.findCollectionByNameOrId('organizations');
  organizations.addIndex('idx_organizations_code', true, 'code', '');
  app.save(organizations);

  const submissions = app.findCollectionByNameOrId('submissions');
  const relation = submissions.fields.getByName('org_id');
  if (!relation) {
    submissions.fields.add(new RelationField({
      name: 'org_id', collectionId: organizations.id, maxSelect: 1, required: false
    }));
    app.save(submissions);
  } else if (relation.type() !== 'relation' || relation.collectionId !== organizations.id ||
             relation.required || relation.maxSelect !== 1) {
    throw new Error('Review incompatible submissions.org_id before migrating');
  }

  for (const org of readJson('organizations.json')) {
    const existing = app.findRecordsByFilter('organizations', 'code = {:code}', '', 1, 0, { code: org.code });
    if (existing.length) continue;
    const record = new Record(organizations);
    record.set('code', org.code);
    record.set('name', org.name);
    app.save(record);
  }
});
