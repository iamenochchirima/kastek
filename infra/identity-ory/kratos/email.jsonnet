function(ctx) {
  recipient: ctx.recipient,
  template_type: ctx.template_type,
  subject: ctx.subject,
  body: ctx.body,
  html_body: ctx.html_body,
  template_data: if std.objectHas(ctx, 'template_data') then ctx.template_data else {},
}
