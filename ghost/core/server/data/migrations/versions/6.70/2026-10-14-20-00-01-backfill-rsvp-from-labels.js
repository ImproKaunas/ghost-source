const logging = require('@tryghost/logging');
const ObjectID = require('bson-objectid').default;
const { createTransactionalMigration } = require('../../utils');

// Until now a registration was a member label named `rsvp:<post-slug>`
// (or the frontmatter `rsvp.label` override). Import those memberships
// into the rsvp table as single-seat registrations. The labels are left in
// place: they live on as an email-targeting projection of the table.
module.exports = createTransactionalMigration(
  async function up(connection) {
    const posts = await connection('posts')
      .join('posts_tags', 'posts_tags.post_id', 'posts.id')
      .join('tags', 'tags.id', 'posts_tags.tag_id')
      .leftJoin('posts_meta', 'posts_meta.post_id', 'posts.id')
      .where('tags.slug', 'hash-rsvp')
      .select('posts.id', 'posts.slug', 'posts_meta.frontmatter');

    const labelNameFor = (post) => {
      const fallback = `rsvp:${post.slug}`;
      try {
        return JSON.parse(post.frontmatter).rsvp.label || fallback;
      } catch (err) {
        // no frontmatter, no rsvp key or malformed JSON — the default name stands
        return fallback;
      }
    };

    const labels = await connection('labels')
      .whereIn('name', [...new Set(posts.map(labelNameFor))])
      .select('id', 'name');
    const labelIdByName = new Map(labels.map((label) => [label.name, label.id]));

    const memberships = await connection('members_labels')
      .whereIn(
        'label_id',
        labels.map((label) => label.id),
      )
      .select('label_id', 'member_id');

    const registered = new Set(
      (await connection('rsvp').select('post_id', 'member_id')).map(
        (row) => `${row.post_id}:${row.member_id}`,
      ),
    );

    const rows = posts.flatMap((post) => {
      const labelId = labelIdByName.get(labelNameFor(post));
      return memberships
        .filter(
          (membership) =>
            membership.label_id === labelId &&
            !registered.has(`${post.id}:${membership.member_id}`),
        )
        .map((membership) => ({
          id: ObjectID().toHexString(),
          post_id: post.id,
          member_id: membership.member_id,
          party: 1,
          created_at: new Date(),
        }));
    });

    if (rows.length) {
      await connection.batchInsert('rsvp', rows);
    }

    logging.info(`Imported ${rows.length} label-based registrations for ${posts.length} rsvp posts`);
  },
  async function down() {
    // The imported rows go down with the table (previous migration); the
    // labels they came from were never touched.
    logging.info('Keeping rsvp registrations (labels still hold the originals)');
  },
);
