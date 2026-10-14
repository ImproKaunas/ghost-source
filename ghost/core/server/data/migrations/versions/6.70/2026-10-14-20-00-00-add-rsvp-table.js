const { addTable } = require('../../utils');

// Event registrations (local fork feature) move out of member labels into
// their own table; see schema.js for the column semantics.
module.exports = addTable('rsvp', {
  id: { type: 'string', maxlength: 24, nullable: false, primary: true },
  post_id: {
    type: 'string',
    maxlength: 24,
    nullable: false,
    references: 'posts.id',
    cascadeDelete: true,
  },
  member_id: {
    type: 'string',
    maxlength: 24,
    nullable: false,
    references: 'members.id',
    cascadeDelete: true,
  },
  party: { type: 'integer', nullable: false, unsigned: true, defaultTo: 1 },
  created_at: { type: 'dateTime', nullable: false },
  updated_at: { type: 'dateTime', nullable: true },
  '@@UNIQUE_CONSTRAINTS@@': [['post_id', 'member_id']],
});
