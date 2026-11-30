export default defineHandler(event => useMongocampApi(event).systemApi.version())
