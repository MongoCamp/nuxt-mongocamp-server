// 2.11.0: runs after 2026-12-01-welcome (the order of the ids)
export default defineMongocampMigration({
  async up({ db }) {
    await db.collection('settings').updateMany({}, { $set: { flagged: true } })
  },
})
