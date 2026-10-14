const logging = require('@tryghost/logging');
const ObjectID = require('bson-objectid').default;
const { createTransactionalMigration } = require('../../utils');

// Until now a registration was a member label named `rsvp:<post-slug>`
// (or the frontmatter `rsvp.label` override). Import those memberships
// into the rsvp table as size-1 registrations. The labels are left in
// place: they live on as an email-targeting projection of the table.
module.exports = createTransactionalMigration(
  async function up(connection) {
    const posts = await connection('posts')
      .join('posts_tags', 'posts_tags.post_id', 'posts.id')
      .join('tags', 'tags.id', 'posts_tags.tag_id')
      .leftJoin('posts_meta', 'posts_meta.post_id', 'posts.id')
      .where('tags.slug', 'hash-rsvp')
      .select('posts.id', 'posts.slug', 'posts_meta.frontmatter');

    let imported = 0;
    for (const post of posts) {
      let labelName = `rsvp:${post.slug}`;
      try {
        labelName = JSON.parse(post.frontmatter).rsvp.label || labelName;
      } catch (err) {
        // no frontmatter, no rsvp key or malformed JSON — the default name stands
      }

      const label = await connection('labels').where('name', labelName).first('id');
      if (!label) {
        continue;
      }

      const memberIds = await connection('members_labels')
        .where('label_id', label.id)
        .pluck('member_id');
      const registered = await connection('rsvp').where('post_id', post.id).pluck('member_id');
      const missing = memberIds.filter((memberId) => !registered.includes(memberId));

      if (missing.length) {
        await connection('rsvp').insert(
          missing.map((memberId) => ({
            id: ObjectID().toHexString(),
            post_id: post.id,
            member_id: memberId,
            size: 1,
            created_at: new Date(),
          })),
        );
        imported += missing.length;
      }
    }

    logging.info(`Imported ${imported} label-based registrations for ${posts.length} rsvp posts`);
  },
  async function down() {
    // The imported rows go down with the table (previous migration); the
    // labels they came from were never touched.
    logging.info('Keeping rsvp registrations (labels still hold the originals)');
  },
);
