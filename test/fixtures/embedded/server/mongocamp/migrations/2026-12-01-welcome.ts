// 2.11.0: a migration of the e2e fixture, applied once at the start (the file name is the id)
export default defineMongocampMigration({
  description: 'a welcome setting',
  async up({ db }) {
    await db.collection('settings').insertOne({ key: 'welcome', text: 'hello' })
  },
})
