---
"@spinajs/configuration-aws-secretmanager-protocol": patch
---

Reading a hierarchy with `aws-parameters://<path>/*` no longer writes the decrypted parameter values to the log. The log entry of an AWS request keeps the command and its input and leaves out the output. If the log of an application stored such entries, treat the parameters read this way as exposed.
