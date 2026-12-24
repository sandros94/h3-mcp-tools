export default defineEndpoint({
  method: "POST",

  handler: (event) => signOut(event),
});
