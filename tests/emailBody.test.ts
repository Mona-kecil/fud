import { expect, test } from "vitest";
import { slimHtml } from "../domain/emailBody";

test("slimHtml drops hidden markup and attributes while keeping tags and text", () => {
  const html = `
    <html lang="en"><HEAD><title>Hidden</title><style>Hidden</style></HEAD>
    <body class="receipt"><!-- Hidden <td>comment</td> -->
    <STYLE media="all">Hidden</STYLE><script>Hidden</script>
    <table width=600><tr><td data-label="a > b" title='a < b'>
      Paid   &amp;\n received <span id=amount>42</span><br />
      <IMG src="hidden" /><img src=hidden><img></img>
    </td></tr></table><script-note hidden>Kept</script-note></body></html>
  `;
  const slim = slimHtml(html);
  expect(slim).toBe(
    "<html> <body> <table><tr><td> Paid &amp; received <span>42</span><br/> </td></tr></table><script-note>Kept</script-note></body></html>",
  );
  expect(slimHtml(slim)).toBe(slim);
});

test("slimHtml keeps text after an element that never closes", () => {
  expect(slimHtml("<style>a{}<table><tr><td>Total</td></tr></table>")).toBe(
    "a{}<table><tr><td>Total</td></tr></table>",
  );
});
