#!/usr/bin/env bash
# One-time setup, run from this PC: makes an AWS user that may only call Bedrock models and
# gives its keys to the GhostDock server, which passes them to the admin's apps.
# The keys go straight from AWS to the server and are never printed.
set -euo pipefail

SERVER="${SERVER:?set SERVER=ubuntu@<instance-ip>}"
KEY="${KEY:?set KEY=<path to the instance .pem>}"
REGION=us-east-1
USER_NAME=ghostdock-bedrock

aws iam get-user --user-name "$USER_NAME" >/dev/null 2>&1 || aws iam create-user --user-name "$USER_NAME" >/dev/null

# Calling and listing models only. The Marketplace lines let a model's first use switch on its access
aws iam put-user-policy --user-name "$USER_NAME" --policy-name bedrock-invoke --policy-document '{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream",
        "bedrock:ListFoundationModels",
        "bedrock:GetFoundationModel",
        "bedrock:ListInferenceProfiles",
        "bedrock:GetInferenceProfile"
      ],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": ["aws-marketplace:ViewSubscriptions", "aws-marketplace:Subscribe"],
      "Resource": "*"
    }
  ]
}'

# Running this again replaces the old keys
for old in $(aws iam list-access-keys --user-name "$USER_NAME" --query 'AccessKeyMetadata[].AccessKeyId' --output text); do
  aws iam delete-access-key --user-name "$USER_NAME" --access-key-id "$old"
done

# The Windows CLI ends its output with a carriage return, which would become part of the secret
aws iam create-access-key --user-name "$USER_NAME" --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text \
  | tr -d '\r' | ssh -i "$KEY" -o BatchMode=yes "$SERVER" "read -r id secret && sudo sed -i '/^BEDROCK_/d' /etc/deadshot/panel.env \
      && printf 'BEDROCK_ACCESS_KEY_ID=%s\nBEDROCK_SECRET_ACCESS_KEY=%s\nBEDROCK_REGION=$REGION\n' \"\$id\" \"\$secret\" | sudo tee -a /etc/deadshot/panel.env >/dev/null \
      && sudo systemctl restart deadshot-panel && echo 'Bedrock keys saved on the server, panel restarted'"
