export default defineHandler(event => useMongocampEventApi(event).systemApi.version())
