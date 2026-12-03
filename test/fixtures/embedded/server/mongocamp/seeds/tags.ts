// 2.11.0: a seed of the e2e fixture; a production build does not run it (SEED_ON_START is true in development only)
export default defineMongocampSeed({ collection: 'tags', key: ['name'], documents: [{ name: 'demo' }] })
