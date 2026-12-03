// step 11: a data change that runs once per database — emails stored before step 6 may have capitals
export default defineMongocampMigration({
  description: 'store the emails of the customers in lower case',
  async up({ db }) {
    await db.collection('customers').updateMany({ email: { $regex: '[A-Z]' } }, [{ $set: { email: { $toLower: '$email' } } }])
  },
})
