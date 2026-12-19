const PocketBase = require('pocketbase/cjs');
const organizations = require('../pocketbase/organizations.json');

async function seed() {
  const { POCKETBASE_URL, POCKETBASE_ADMIN_EMAIL, POCKETBASE_ADMIN_PASSWORD } = process.env;
  if (!POCKETBASE_URL || !POCKETBASE_ADMIN_EMAIL || !POCKETBASE_ADMIN_PASSWORD) {
    throw new Error('Set POCKETBASE_URL, POCKETBASE_ADMIN_EMAIL and POCKETBASE_ADMIN_PASSWORD');
  }

  const pb = new PocketBase(POCKETBASE_URL);
  await pb.collection('_superusers').authWithPassword(POCKETBASE_ADMIN_EMAIL, POCKETBASE_ADMIN_PASSWORD);
  const collection = pb.collection('organizations');
  for (const org of organizations) {
    const { items } = await collection.getList(1, 1, {
      filter: pb.filter('code = {:code}', { code: org.code }),
      fields: 'id',
      skipTotal: true
    });
    if (!items.length) {
      await collection.create(org);
      console.log('Created', org.code);
    }
  }
}

seed().catch(err => {
  console.error('Organization seed failed:', err.message);
  process.exitCode = 1;
});
