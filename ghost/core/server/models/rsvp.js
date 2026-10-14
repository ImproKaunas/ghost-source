const ghostBookshelf = require('./base');

// Event registration (local fork feature): one row per member per event post.
// `party` counts the seats the registration fills (see schema.js).
const Rsvp = ghostBookshelf.Model.extend({
  tableName: 'rsvp',

  post() {
    return this.belongsTo('Post', 'post_id', 'id');
  },

  member() {
    return this.belongsTo('Member', 'member_id', 'id');
  },
});

module.exports = {
  Rsvp: ghostBookshelf.model('Rsvp', Rsvp),
};
