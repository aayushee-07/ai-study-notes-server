const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
    
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});
console.log(process.env.EMAIL_USER);
console.log(process.env.EMAIL_PASS);

const sendEmail = async ({ to, subject, text, html }) => {
  return transporter.sendMail({
    from: `"AI Study Notes" <${process.env.EMAIL_USER}>`,
    to,
    subject,
    text,
    html,
  });
};

module.exports = sendEmail;