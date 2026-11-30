# 3. Validation

The schema of step 2 already gives you the types. Add `validation: 'error'` so the server also **refuses** documents that do not fit:

<<< @/tutorial/app/server/mongocamp/customers.ts{11-12}

| `validation` | A write through the API | The MongoDB validator |
| --- | --- | --- |
| `'off'` | not checked | not touched |
| `'warn'` (default) | checked; an invalid document is **stored** and logged | logs |
| `'error'` | refused with `400` | refuses |

::: tip Start strict
`'warn'` is the default so that declaring an existing collection does not break its writers. For a new collection start with `'error'`.
:::

The server turns the schema into a `$jsonSchema` validator of the collection, so the shell and other services are checked too. Partial updates (`$set`) are checked by that validator, whole documents by the schema itself.

## Show the errors in a form

A refused write throws a `MongocampRequestError`. Its `issues` name the fields:

<<< @/tutorial/app/components/CustomerList.vue#insert

<<< @/tutorial/app/components/CustomerList.vue#form

Inserting `{ name: '', email: 'not an email' }` answers `400` with two issues:

```json
{
  "code": 4010,
  "msg": "the document does not match the schema of the collection customers",
  "additionalInfo": "",
  "issues": [
    { "path": "name", "message": "Too small: expected string to have >=1 characters" },
    { "path": "email", "message": "Invalid email address" }
  ]
}
```

The messages come from your schema library. Change them there (`z.string().min(1, 'a name, please')`). See [Errors](/server/errors#invalid-documents) for the shape of every error.
