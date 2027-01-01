/** `http.FatalTemplate` as the package ships it: the 500 page sent when no response template can be rendered. */
export const DEFAULT_FATAL_TEMPLATE = `<html>
                      <head>
                        <title>Oooops !</title>
                      </head>
                      <body>
                        <h1>HTTP 500 - Internal Server Error</h1>
                        <div>Looks like we're having some server issues.</div>
                        <hr />
                        <div>
                          Go back to the previous page and try again. If you think something is broken, report a problem with fallowing ticket number:
                        </div>
                        <h3> Ticket no. {ticket}</h3>
                      </body>
                    </html>`;

/** `http.maintenance.message` as the package ships it. */
export const DEFAULT_MAINTENANCE_MESSAGE = 'The service is down for maintenance, try again later';
